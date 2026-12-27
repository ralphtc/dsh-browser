"""An invisible screen with an ordinary browser on it, for a person signing in from the side panel.

The browser has no DevTools connection: it is a normal window on a private, headless GNOME
Shell. Its picture is a screen cast, and the person's mouse and keyboard reach it as the
desktop's own input. Nothing else can open windows on this screen, and it ends with this
process. Agents are never connected to it.

Messages are one JSON object per line. In: move, button, wheel, touch, key, text, size; the end of the input ends it.
Out: shown, frame (followed by its JPEG bytes), typing, error, ended.

Run with --check to report whether this computer has what the screen needs.
"""
import ctypes
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time

MISSING = []
try:
    import gi
    gi.require_version("Gst", "1.0")
    from gi.repository import Gio, GLib, Gst
    Gst.init(None)
    for element in ("pipewiresrc", "videoconvert", "jpegenc", "appsink"):
        if Gst.ElementFactory.find(element) is None:
            MISSING.append("GStreamer " + element)
except Exception:  # noqa: BLE001 - any import failure means the same thing
    MISSING.append("Python GObject bindings with GStreamer")
for program in ("gnome-shell", "dbus-daemon"):
    if shutil.which(program) is None:
        MISSING.append(program)
RUNTIME = os.environ.get("XDG_RUNTIME_DIR", "")
if not (RUNTIME and os.path.exists(os.path.join(RUNTIME, "pipewire-0"))):
    MISSING.append("a running PipeWire")

if "--check" in sys.argv:
    print(json.dumps({"ok": not MISSING, "missing": MISSING}))
    sys.exit(0)

OPTIONS = json.loads(sys.argv[1])
OUT = os.fdopen(os.dup(1), "wb", buffering=0)
os.dup2(2, 1)  # nothing a library prints can end up between the messages


class Writer(threading.Thread):
    """Sends messages in order and only the newest picture, so a slow reader never holds up input or the end."""

    def __init__(self):
        super().__init__(daemon=True)
        self.lock, self.messages, self.frame, self.closed = threading.Condition(), [], None, False
        self.start()

    def put(self, message, body=None):
        with self.lock:
            if body is None:
                self.messages.append((message, b""))
            else:
                self.frame = (message, body)
            self.lock.notify()

    def run(self):
        while True:
            with self.lock:
                self.lock.wait_for(lambda: self.messages or self.frame or self.closed)
                if self.messages:
                    message, body = self.messages.pop(0)
                elif self.closed:
                    return
                else:
                    (message, body), self.frame = self.frame, None
            view = memoryview(json.dumps(message).encode() + b"\n" + body)
            try:
                while view:
                    view = view[OUT.write(view):]
            except OSError:
                return  # the plugin is gone; the end of its input ends this process

    def close(self):
        with self.lock:
            self.closed, self.frame = True, None
            self.lock.notify()
        self.join(2)


WRITER = Writer()
send = WRITER.put


BUS_CONFIG = """<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path=%s</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>
"""
# Only the browser: no top bar, no overview (it can start other programs), no messages, and every window fills the
# screen, also one a site opens. It notes in files when a window is there, its size and whether a text field has the
# focus, and closes the windows when asked to in the same way.
EXTENSION = """import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
const note = (name, text) => GLib.file_set_contents(GLib.build_filenamev([GLib.get_user_runtime_dir(), name]), text);
export default class {
	enable() {
		const lm = Main.layoutManager;
		Main.sessionMode.hasOverview = Main.sessionMode.hasRunDialog = false;
		lm.connect('startup-complete', () => Main.overview.hide());
		lm.removeChrome(lm.panelBox);
		lm.panelBox.hide();
		Main.messageTray.bannerBlocked = true;
		if (Main.keyboard) Main.keyboard._lastDeviceIsTouchscreen = () => false; // the person's device has its own
		global.display.connect('window-created', (_display, window) => {
			if (window.get_window_type() !== Meta.WindowType.NORMAL) return;
			const fill = () => { if (window.minimized) window.unminimize(); if (window.can_maximize() && !window.is_maximized()) window.maximize(); };
			window.connect('notify::minimized', fill);
			window.connect('size-changed', () => { const r = window.get_frame_rect(); note('size', r.width + 'x' + r.height); });
			window.connect('shown', () => { fill(); window.activate(global.get_current_time()); note('window', '1'); });
		});
		let typing = false, closing = false;
		GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
			const now = !!Main.inputMethod.currentFocus;
			if (now !== typing) note('typing', (typing = now) ? '1' : '0');
			if (!closing && GLib.file_test(GLib.build_filenamev([GLib.get_user_runtime_dir(), 'close']), GLib.FileTest.EXISTS)) {
				closing = true;
				for (const actor of global.get_window_actors()) actor.meta_window.delete(global.get_current_time());
			}
			return true;
		});
	}
	disable() {}
}
"""
EXTENSION_ID = "sign-in-screen@dsh-browser"
SETTINGS = """[org/gnome/shell]
enabled-extensions=['%s']
disable-extension-version-validation=true
welcome-dialog-last-shown-version='9999'
[org/gnome/desktop/interface]
enable-animations=false
enable-hot-corners=false
cursor-blink=false
[org/gnome/desktop/input-sources]
sources=[('xkb', 'us')]
[org/gnome/desktop/screensaver]
lock-enabled=false
[org/gnome/desktop/session]
idle-delay=uint32 0
[org/gnome/mutter]
dynamic-workspaces=false
center-new-windows=false
""" % EXTENSION_ID

KEYSYMS = {
    "Enter": 0xFF0D, "Tab": 0xFF09, "Backspace": 0xFF08, "Delete": 0xFFFF, "Escape": 0xFF1B, "ArrowUp": 0xFF52, "ArrowDown": 0xFF54,
    "ArrowLeft": 0xFF51, "ArrowRight": 0xFF53, "Home": 0xFF50, "End": 0xFF57, "PageUp": 0xFF55, "PageDown": 0xFF56, "Insert": 0xFF63,
    "ContextMenu": 0xFF67, "Shift": 0xFFE1, "Control": 0xFFE3, "Alt": 0xFFE9, **{"F%d" % n: 0xFFBD + n for n in range(1, 13)},
}
BUTTONS = {"left": 0x110, "right": 0x111, "middle": 0x112}
MUTTER = "org.gnome.Mutter."
LOOP = GLib.MainLoop()
DATA_DIRS = os.environ.get("XDG_DATA_DIRS") or "/usr/local/share:/usr/share"


def die_with_parent():
    ctypes.CDLL(None).prctl(1, signal.SIGKILL)  # PR_SET_PDEATHSIG: nothing outlives this process


def orphans():
    """Processes left to this one by their parents (it adopts them, see main)."""
    found = []
    for name in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open("/proc/%s/stat" % name) as file:
                if int(file.read().rpartition(")")[2].split()[1]) == os.getpid():
                    found.append(int(name))
        except (OSError, ValueError):
            pass
    return found


class Screen:
    def __init__(self):
        self.home = tempfile.mkdtemp(prefix="dsh-sign-in-", dir=RUNTIME)
        self.children, self.browser, self.pipe, self.stream, self.queue = [], None, None, None, []
        self.width, self.height, self.seq, self.clip, self.ending = 0, 0, 0, "", False
        self.busy, self.shown, self.typing, self.last, self.fingers, self.rolled = False, False, False, b"", set(), [0.0, 0.0]
        self.old, self.moving, self.appeared, self.held, self.late = None, False, False, None, None

    # ---- the private desktop ----
    def spawn(self, args, env, log):
        with open(os.path.join(self.home, log), "wb") as file:
            child = subprocess.Popen(args, env=env, stdin=subprocess.DEVNULL, stdout=file, stderr=file, preexec_fn=die_with_parent)
        self.children.append(child)
        return child

    def start(self):
        for folder in ("config/glib-2.0/settings", "share/gnome-shell/extensions/" + EXTENSION_ID, "config/gtk-3.0", "config/gtk-4.0", "data", "cache", "state"):
            os.makedirs(os.path.join(self.home, folder), mode=0o700)
        # The person's own fonts and folders; everything else about their desktop stays out.
        user = os.path.expanduser("~")
        config, data = os.environ.get("XDG_CONFIG_HOME") or user + "/.config", os.environ.get("XDG_DATA_HOME") or user + "/.local/share"
        for source, name in ((config + "/fontconfig", "config/fontconfig"), (config + "/user-dirs.dirs", "config/user-dirs.dirs"), (data + "/fonts", "data/fonts")):
            if os.path.exists(source):
                os.symlink(source, os.path.join(self.home, name))

        def put(name, text):
            with open(os.path.join(self.home, name), "w") as file:
                file.write(text)
        bus = os.path.join(self.home, "bus")
        put("bus.conf", BUS_CONFIG % bus)
        put("config/glib-2.0/settings/keyfile", SETTINGS)
        for version in ("3.0", "4.0"):  # a blinking cursor would be a new picture twice a second
            put("config/gtk-%s/settings.ini" % version, "[Settings]\ngtk-cursor-blink=0\ngtk-enable-animations=0\n")
        put("share/gnome-shell/extensions/%s/extension.js" % EXTENSION_ID, EXTENSION)
        put("share/gnome-shell/extensions/%s/metadata.json" % EXTENSION_ID, json.dumps({"uuid": EXTENSION_ID, "name": "Sign-in screen", "description": "Only the browser window", "shell-version": [str(n) for n in range(45, 80)]}))
        address = "unix:path=" + bus
        env = {k: v for k, v in os.environ.items() if k not in ("DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "GNOME_SETUP_DISPLAY", "DESKTOP_STARTUP_ID", "XDG_ACTIVATION_TOKEN")}
        env.update(
            XDG_RUNTIME_DIR=self.home, PIPEWIRE_RUNTIME_DIR=RUNTIME, DBUS_SESSION_BUS_ADDRESS=address, DBUS_SYSTEM_BUS_ADDRESS=address,
            GSETTINGS_BACKEND="keyfile", XDG_CONFIG_HOME=os.path.join(self.home, "config"), XDG_DATA_HOME=os.path.join(self.home, "data"),
            XDG_DATA_DIRS=os.path.join(self.home, "share") + ":" + DATA_DIRS,
            XDG_CACHE_HOME=os.path.join(self.home, "cache"), XDG_STATE_HOME=os.path.join(self.home, "state"), XDG_SESSION_TYPE="wayland",
            XDG_CURRENT_DESKTOP="GNOME", GNOME_SHELL_SESSION_MODE="user", NO_AT_BRIDGE="1",
        )
        self.env = env
        self.spawn(["dbus-daemon", "--nofork", "--config-file=" + os.path.join(self.home, "bus.conf")], env, "bus.log")
        self.until(lambda: os.path.exists(bus), 5, "The private message bus did not start.")
        self.bus = Gio.DBusConnection.new_for_address_sync(address, Gio.DBusConnectionFlags.AUTHENTICATION_CLIENT | Gio.DBusConnectionFlags.MESSAGE_BUS_CONNECTION, None, None)
        self.spawn(["gnome-shell", "--headless", "--no-x11", "--wayland-display=sign-in"], env, "shell.log")
        self.until(lambda: self.owned(MUTTER + "RemoteDesktop") and self.owned(MUTTER + "ScreenCast"), 20, "The invisible desktop did not start.")
        self.remote = self.call(MUTTER + "RemoteDesktop", "/org/gnome/Mutter/RemoteDesktop", MUTTER + "RemoteDesktop", "CreateSession", None)[0]
        session = self.call(MUTTER + "RemoteDesktop", self.remote, "org.freedesktop.DBus.Properties", "Get", GLib.Variant("(ss)", (MUTTER + "RemoteDesktop.Session", "SessionId")))[0]
        self.cast = self.call(MUTTER + "ScreenCast", "/org/gnome/Mutter/ScreenCast", MUTTER + "ScreenCast", "CreateSession", GLib.Variant("(a{sv})", ({"remote-desktop-session-id": GLib.Variant("s", session)},)))[0]
        self.bus.signal_subscribe(None, MUTTER + "RemoteDesktop.Session", "SelectionTransfer", self.remote, None, 0, self.on_paste)
        self.show(OPTIONS["width"], OPTIONS["height"], first=True)
        self.input("EnableClipboard", GLib.Variant("(a{sv})", ({},)))
        self.press("Shift")  # the virtual keyboard and pointer appear with their first event, which is lost
        self.move({"x": 0.5, "y": 0.5})
        if OPTIONS.get("touch"):
            for phase in ("start", "end"):
                self.touch({"phase": phase, "x": 0, "y": 0})
        self.browser = self.spawn([*OPTIONS["command"]], {**env, "WAYLAND_DISPLAY": "sign-in", "XDG_DATA_DIRS": DATA_DIRS}, "browser.log")
        GLib.timeout_add(100, self.watch)

    def until(self, test, seconds, message):
        end = time.monotonic() + seconds
        context = LOOP.get_context()
        while not test():
            if time.monotonic() > end or any(c.poll() is not None for c in self.children):
                raise RuntimeError(message)
            context.iteration(False)
            time.sleep(0.02)

    def owned(self, name):
        return self.call("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus", "NameHasOwner", GLib.Variant("(s)", (name,)))[0]

    def call(self, name, path, interface, method, args):
        return self.bus.call_sync(name, path, interface, method, args, None, Gio.DBusCallFlags.NONE, 8000, None).unpack()

    def input(self, method, args):
        return self.call(MUTTER + "RemoteDesktop", self.remote, MUTTER + "RemoteDesktop.Session", method, args)

    # ---- the picture ----
    def show(self, width, height, first=False):
        """Show a screen of this size. A new size is a new screen: its window moves there before the old one goes."""
        if (width, height) == (self.width, self.height):
            return
        stream = self.call(MUTTER + "ScreenCast", self.cast, MUTTER + "ScreenCast.Session", "RecordVirtual", GLib.Variant("(a{sv})", ({"cursor-mode": GLib.Variant("u", 0)},)))[0]
        self.appeared, self.held = False, None
        nodes = []
        watch = self.bus.signal_subscribe(None, MUTTER + "ScreenCast.Stream", "PipeWireStreamAdded", stream, None, 0, lambda *a: nodes.append(a[5].unpack()[0]))
        if first:
            self.input("Start", None)
        else:
            self.call(MUTTER + "ScreenCast", stream, MUTTER + "ScreenCast.Stream", "Start", None)
        self.until(lambda: nodes, 8, "The invisible screen has no picture.")
        self.bus.signal_unsubscribe(watch)
        pipe = Gst.parse_launch(
            "pipewiresrc path=%d do-timestamp=true keepalive-time=1000 ! video/x-raw,width=%d,height=%d,max-framerate=%d/1 ! videoconvert ! jpegenc quality=%d ! appsink name=out emit-signals=true max-buffers=1 drop=true sync=false"
            % (nodes[0], width, height, OPTIONS.get("fps", 30), OPTIONS.get("quality", 78)))
        pipe.get_by_name("out").connect("new-sample", self.on_frame, width, height)
        self.old = (self.pipe, self.stream) if self.pipe else None
        self.pipe, self.stream, self.width, self.height = pipe, stream, width, height
        pipe.set_state(Gst.State.PLAYING)
        if self.old:
            # Until the window is on the new screen, input would miss it and the picture would be an empty desktop.
            self.busy = self.moving = True
            GLib.timeout_add(20, self.moved, time.monotonic() + 2)

    def moved(self, latest):
        if self.old and self.appeared:
            pipe, stream = self.old
            self.old = None
            pipe.set_state(Gst.State.NULL)
            try:
                self.call(MUTTER + "ScreenCast", stream, MUTTER + "ScreenCast.Stream", "Stop", None)
            except GLib.Error:
                pass  # it went with its reader
        if (self.old or self.noted("size") != "%dx%d" % (self.width, self.height)) and time.monotonic() < latest:
            return True
        GLib.timeout_add(40, self.arrived)  # one more picture, with the window on it
        return False

    def arrived(self):
        self.moving = False
        if self.held:
            self.out(*self.held)
        self.go_on()
        return False

    def noted(self, name):
        try:
            with open(os.path.join(self.home, name)) as file:
                return file.read()
        except OSError:
            return ""

    def on_frame(self, sink, width, height):  # on GStreamer's thread
        buffer = sink.emit("pull-sample").get_buffer()
        ok, data = buffer.map(Gst.MapFlags.READ)
        if ok:
            body = bytes(data.data)
            buffer.unmap(data)
            GLib.idle_add(self.out, body, width, height)
        return Gst.FlowReturn.OK

    def out(self, body, width, height):
        if (width, height) != (self.width, self.height):
            return False
        self.appeared, self.held = True, (body, width, height)
        if not self.moving and body != self.last:
            self.last = body
            self.seq += 1
            send({"type": "frame", "seq": self.seq, "width": width, "height": height, "bytes": len(body)}, body)
        return False

    # ---- the person's input, in order ----
    def take(self, message):
        self.queue.append(message)
        self.run()

    def run(self):
        while self.queue and not self.busy and not self.ending:
            message = self.queue.pop(0)
            try:
                self.do(message)
            except GLib.Error as error:
                send({"type": "error", "message": "input: " + str(error.message)[:200]})

    def do(self, m):
        kind = m.get("type")
        if kind == "move":
            self.move(m)
        elif kind == "button":
            self.move(m)
            held = [KEYSYMS[k] for k in m.get("modifiers", []) if k in ("Shift", "Control")]
            for sym in held:
                self.input("NotifyKeyboardKeysym", GLib.Variant("(ub)", (sym, True)))
            self.input("NotifyPointerButton", GLib.Variant("(ib)", (BUTTONS.get(m.get("button"), BUTTONS["left"]), bool(m.get("down")))))
            for sym in held:
                self.input("NotifyKeyboardKeysym", GLib.Variant("(ub)", (sym, False)))
        elif kind == "touch":
            self.touch(m)
        elif kind == "wheel":
            self.move(m)
            self.wheel(0, float(m.get("dy", 0)))
            self.wheel(1, float(m.get("dx", 0)))
        elif kind == "key":
            key = str(m.get("key", ""))
            if len(key) == 1 and not " " <= key <= "~":
                self.paste(key)
            else:
                self.press(*(["+"] if key == "+" else key.split("+")))
        elif kind == "text":
            text = str(m.get("text", ""))
            if len(text) <= 64 and all(" " <= c <= "~" for c in text):
                for c in text:
                    self.press(c)
            else:
                self.paste(text)  # a keyboard layout has only some languages' letters
        elif kind == "size":
            self.show(int(m["width"]), int(m["height"]))

    def move(self, m):
        if "x" in m and "y" in m:
            x, y = min(max(float(m["x"]), 0), 1) * (self.width - 1), min(max(float(m["y"]), 0), 1) * (self.height - 1)
            self.input("NotifyPointerMotionAbsolute", GLib.Variant("(sdd)", (self.stream, x, y)))

    def wheel(self, axis, pixels):
        """In whole wheel steps, 120 px each: what finer amounts come to differs between browser versions."""
        if abs(pixels) >= 90:  # a mouse wheel's own steps
            steps, self.rolled[axis] = max(1, round(abs(pixels) / 120)) * (1 if pixels > 0 else -1), 0.0
        else:  # a trackpad's many small ones
            self.rolled[axis] = pixels + (self.rolled[axis] if self.rolled[axis] * pixels > 0 else 0.0)
            steps = int(self.rolled[axis] / 120)
            self.rolled[axis] -= steps * 120
        if steps:
            self.input("NotifyPointerAxisDiscrete", GLib.Variant("(ui)", (axis, steps)))

    def touch(self, m):
        """A finger on the panel is a finger on this screen: the browser itself makes it a tap, a scroll or a zoom."""
        slot, phase = int(m.get("id", 0)), m.get("phase")
        if phase == "end":
            if slot in self.fingers:
                self.fingers.remove(slot)
                self.input("NotifyTouchUp", GLib.Variant("(u)", (slot,)))
        elif phase == "start" or slot in self.fingers:
            self.fingers.add(slot)
            x, y = min(max(float(m["x"]), 0), 1) * (self.width - 1), min(max(float(m["y"]), 0), 1) * (self.height - 1)
            self.input("NotifyTouchDown" if phase == "start" else "NotifyTouchMotion", GLib.Variant("(sudd)", (self.stream, slot, x, y)))

    def press(self, *keys):
        if "Alt" in keys and (len(keys) != 2 or not (len(keys[1]) == 1 and keys[1].isalnum() or keys[1] in ("ArrowLeft", "ArrowRight"))):
            return  # the desktop's own shortcuts, not the page's
        syms = [KEYSYMS[k] if k in KEYSYMS else ord(k) for k in keys if k in KEYSYMS or len(k) == 1]
        for sym in syms:
            self.input("NotifyKeyboardKeysym", GLib.Variant("(ub)", (sym, True)))
        for sym in reversed(syms):
            self.input("NotifyKeyboardKeysym", GLib.Variant("(ub)", (sym, False)))

    def paste(self, text):
        """Through this screen's own clipboard, which goes with it. What follows waits until the page has read it."""
        if not text:
            return
        self.clip, self.busy = text, True
        self.input("SetSelection", GLib.Variant("(a{sv})", ({"mime-types": GLib.Variant("as", ["text/plain;charset=utf-8", "text/plain", "UTF8_STRING"])},)))
        self.press("Control", "v")
        self.release = GLib.timeout_add(1500, self.go_on)

    def on_paste(self, _bus, _sender, _path, _interface, _signal, args):
        _mime, serial = args.unpack()
        reply, fds = self.bus.call_with_unix_fd_list_sync(MUTTER + "RemoteDesktop", self.remote, MUTTER + "RemoteDesktop.Session", "SelectionWrite", GLib.Variant("(u)", (serial,)), None, Gio.DBusCallFlags.NONE, 5000, None, None)
        with os.fdopen(fds.get(reply.unpack()[0]), "wb") as file:
            file.write(self.clip.encode())
        self.input("SelectionWriteDone", GLib.Variant("(ub)", (serial, True)))
        if self.busy:
            GLib.source_remove(self.release)
            self.release = GLib.timeout_add(60, self.go_on)

    def go_on(self):
        self.busy = False
        self.run()
        return False

    # ---- the end ----
    def watch(self):
        if self.browser.poll() is not None:
            LOOP.quit()
            return False
        if not self.shown and self.noted("window"):
            self.late = self.late or time.monotonic() + 1.5
            self.shown = self.noted("size") == "%dx%d" % (self.width, self.height) or time.monotonic() > self.late
            if not self.shown:
                return True
            for name in ("bus", "sign-in"):  # everything that belongs here is connected: no other program can join
                os.unlink(os.path.join(self.home, name))
            send({"type": "shown"})
        typing = self.noted("typing") == "1"
        if typing != self.typing:
            self.typing = typing
            send({"type": "typing", "on": typing})
        if self.children[1].poll() is not None:
            send({"type": "error", "message": "The invisible desktop stopped."})
            self.end()
        return True

    def end(self, *_):
        """Close the browser's windows as a person would: ended by a signal, it drops the logins of the last half minute."""
        if self.ending:
            return True
        self.ending = True
        if not self.browser or self.browser.poll() is not None:
            LOOP.quit()
        elif self.shown:
            open(os.path.join(self.home, "close"), "w").close()
            GLib.timeout_add(5000, self.insist)  # a page may ask whether to leave it
        else:
            self.insist()
        return True

    def insist(self):
        if self.browser.poll() is None:
            self.browser.terminate()
        return False

    def clean(self):
        for child in reversed(self.children):
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(4)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
        if self.pipe:
            self.pipe.set_state(Gst.State.NULL)
        for pid in orphans():  # what the desktop itself had started
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        if not OPTIONS.get("keep"):
            shutil.rmtree(self.home, ignore_errors=True)


def on_signal(number, callback):
    try:
        gi.require_version("GLibUnix", "2.0")
        from gi.repository import GLibUnix
        GLibUnix.signal_add(GLib.PRIORITY_HIGH, number, callback)
    except (ImportError, ValueError, AttributeError):  # older bindings
        GLib.unix_signal_add(GLib.PRIORITY_HIGH, number, callback)


def main():
    if MISSING:
        send({"type": "error", "message": "Missing: " + ", ".join(MISSING)})
        WRITER.close()
        return 3
    ctypes.CDLL(None).prctl(36, 1)  # PR_SET_CHILD_SUBREAPER: whatever the desktop starts can be ended with it
    screen = Screen()
    pending = [b""]

    def on_input(source, condition):
        data = os.read(0, 65536) if condition & GLib.IOCondition.IN else b""
        if not data:
            screen.end()  # the plugin is gone
            return False
        *lines, pending[0] = (pending[0] + data).split(b"\n")
        for line in lines:
            if line.strip():
                screen.take(json.loads(line))
        return True

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        on_signal(sig, screen.end)
    code = 0
    try:
        screen.start()
        GLib.io_add_watch(0, GLib.IOCondition.IN | GLib.IOCondition.HUP, on_input)
        LOOP.run()
        if screen.browser.returncode not in (0, -signal.SIGTERM, None):
            code = 4
    except Exception as error:  # noqa: BLE001 - reported to the plugin, which then uses its other way
        send({"type": "error", "message": str(getattr(error, "message", error))[:300]})
        code = 5
    finally:
        screen.clean()
    send({"type": "ended", "code": code})
    WRITER.close()
    return code


sys.exit(main())
