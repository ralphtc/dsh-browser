# Contributing

Start with the [source build and test setup](README.md#build-from-source).
Use a disposable DSH Web installation and a separate browser profile. Keep
tests local and deterministic. Use invented data, the mock model and local
web fixtures. Never submit real forms or include a personal browser profile.

For a bug fix, include a regression test and describe the failure before the
change. For UI changes, check narrow and wide layouts, keyboard access, light
and dark themes and cancellation. For permissions, exercise both outcomes,
scope, expiry and retries. Document migrations and any newly stored data.

Run the relevant tests, then the full suite and native UI scenarios. Run
`npm run package:verify` in a clean checkout after `npm ci --ignore-scripts`.
Include versions and any skipped checks in the review notes. Review the
[release checklist](docs/RELEASING.md) before changing browser pins.

Contributions are licensed under the [MIT license](LICENSE).
Report security concerns [privately](SECURITY.md).
