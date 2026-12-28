# Contract test baseline

The final contract used by the Build checks is frozen at this SHA-256 (Git blob bytes, independent of checkout line endings):

```text
D6F5ED183C3054BCA670742EA81B49BC5A2F30B199E41E837D8603E1FFB40B73  plugins/magpie-gateway/test/contract.test.js
```

Verify with `git show HEAD:plugins/magpie-gateway/test/contract.test.js | sha256sum` in a byte-preserving shell.

The baseline explicitly separates:

- confirmed, test-only adapters for conditional resource/memory cases; and
- the documented unavailable result with zero network calls when no adapter is configured.

The baseline also covers final-response cross-origin redirects, invalid HTTP status `600`, and the manifest-derived tool exposure name `magpie-gateway__<tool>`. Any future change to `contract.test.js` must be made in the Tests step first and must update this hash before Build runs.
