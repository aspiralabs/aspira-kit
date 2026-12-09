---
"@aspiralabs/ui": patch
---

Fix `InputDate` freezing with "Maximum update depth exceeded" when a date is typed quickly (under about 30 ms per keystroke, as Playwright's `type()` and `fill()` do), and keep the date that was typed. `InputDate` fed each keystroke the mask reported back into `Input`. In a browser that update landed after the next keystroke, so `Input` wrote the older text over the newer text, reported it again, and the two values swapped forever. `InputDate` now hands `Input` only the committed date, and `Input` never writes back text the user typed that its `value` is still catching up to. A parent that saves the date asynchronously (a server action, then a refresh) can pass back earlier dates late without overwriting what the user has typed since.

Fix a cleared `InputDate` inside `<Form>` jumping back to its default date. The field now stays empty and submits `undefined`, so `z.date().optional()` accepts it and `z.date()` shows its required message. Typing or picking a date after a clear, and `reset()`, work as before.
