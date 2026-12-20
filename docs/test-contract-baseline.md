# Contract test baseline

The final contract used by the Build checks is frozen at this SHA-256:

```text
9CAB7BDA5751E94162B7B518E29D1C849AEDD1C805267CF2797161A0E87B87DE  plugins/magpie-gateway/test/contract.test.js
```

The baseline explicitly separates:

- confirmed, test-only adapters for conditional resource/memory cases; and
- the documented unavailable result with zero network calls when no adapter is configured.

The baseline also covers final-response cross-origin redirects, invalid HTTP status `600`, and the manifest-derived tool exposure name `magpie-gateway__<tool>`. Any future change to `contract.test.js` must be made in the Tests step first and must update this hash before Build runs.
