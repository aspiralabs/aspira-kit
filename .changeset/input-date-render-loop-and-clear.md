---
"@aspiralabs/ui": patch
---

Fix two `InputDate` bugs when the field is controlled (a `value` prop, or wired through `Form`).

- A controlled `InputDate` that starts with a date no longer gets stuck in a render loop ("Maximum update depth exceeded") under React StrictMode. The cause was in `Input`: when React re-ran its effects without the field changing, it re-sent the mask's stale empty value through `onValueChange`. `Input` now reports only real changes. `InputDate` also no longer takes the empty string as its display text before deciding to ignore it. The workaround of passing `value` only after mount is no longer needed. The same fix stops StrictMode from blanking an uncontrolled `InputDate` that has a `defaultValue`.
- Selecting the date and pressing Backspace now clears the value: `onChange` and `onValueChange` fire with `undefined`. Before, a controlled field looked empty while the parent still held the date.
