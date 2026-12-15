# Vibe Observability design

Vibe is an incident workstation for a developer and their coding agent. The working sequence is choose a failure, ask about it, inspect a cited source, then review the material that leaves the workspace.

## Reference decisions

- Linear's collection entry informed compact incident rows, deliberate typography and depth from surfaces and rules. Vibe uses a light paper workspace, with its own palette and layout. [Linear reference at 7bbe41f](https://github.com/VoltAgent/awesome-design-md/blob/7bbe41f49bf73c902d5825b4374976c3be3f3f62/design-md/linear.app/DESIGN.md)
- Raycast's entry informed the visible keyboard shortcut, focused input and actionable suggestions beside the input. Vibe uses a persistent form that acts on the selected incident. [Raycast reference at 7bbe41f](https://github.com/VoltAgent/awesome-design-md/blob/7bbe41f49bf73c902d5825b4374976c3be3f3f62/design-md/raycast/DESIGN.md)
- The [public Codex app](https://openai.com/index/introducing-the-codex-app/) shows the usefulness of a conversation beside reviewable work. Vibe brings that pattern to cited incident evidence, with a quiet composer, an explicit scope, and a separate evidence rail. It uses original styling and no OpenAI marks.
- The collection's repository declares MIT. The design here draws on general interaction principles and uses original CSS, typography choices, copy and interface assets. [Collection license at 7bbe41f](https://github.com/VoltAgent/awesome-design-md/blob/7bbe41f49bf73c902d5825b4374976c3be3f3f62/LICENSE)

The project-local Frontend Design skill informed visual hierarchy and original composition. The Accessibility skill informed focus handling, live announcements, reflow and the browser audit. [Reviewed skill pins](docs/skills.md)

## Visual system

| Role | Treatment |
| --- | --- |
| Canvas | Cool paper, `#f2f4f8` |
| Workspace surface | White with a slate hairline |
| Composer | Light blue-white surface, 16 px radius, quiet border and shadow |
| Header and Ask action | Ink, `#172941` |
| Evidence rail | Cool light blue, `#f8faff`, minus visual noise around citations |
| Latest submitted question | Right-aligned pale blue bubble; not a persistent chat history |
| Primary action and citation | Cobalt, `#2444a9` on light surfaces |
| Facts | Cobalt rule and a blue-gray surface |
| Hypotheses | Ochre rule and a warm surface, with model hypotheses explicitly labeled |
| Evidence limits | Neutral gray rule and surface |

Use the system sans stack for prose and the local monospace stack for timestamps, IDs and evidence labels. Squared-off paper panels leave rounding and surface contrast to the composer and handoff dialog. The activity graph uses only the API's hourly counts.

## Interaction

- The incident queue stays to the left of the active incident on desktop. The question and answer are central, with evidence alongside. On narrower screens the same document order stacks vertically, with a keyboard-accessible jump from the composer to the evidence heading.
- The composer includes question suggestions for the evidence available in the selected snapshot. Suggestions fill the field. The user submits explicitly. The latest submitted question is visible above the findings for this view and is not added to the brief or persisted by this UI. Ctrl+K or Command+K focuses incident search.
- Progress reflects the actual step. Deterministic answers are immediate. An explicitly requested local-model run has pending, ready and fallback messages. The answer shows sample scope, and each citation opens and focuses an evidence entry.
- Review the agent brief in a keyboard-accessible dialog before copying or saving it. The brief can include internal labels. The redacted JSON fixture has a separate action and privacy boundary.
- Use semantic headings, visible focus, explicit labels, accessible live feedback and touch-friendly actions. Preserve a 320 CSS pixel layout. Keep the app local with system fonts, vanilla CSS and JavaScript, the shipped read-only APIs, and no external visual resources.

## Local import workstation

The Sentry import screen uses the same Vibe typography, cobalt labels and
quiet review surfaces, with a two-step prepare/review layout. A human never
needs to send the original file to a coding agent. The evidence rail shows
reported facts and limits before the copy and download actions. The exact
handoff is available in a read-only disclosure; there is no automatic send.
Inputs invalidate previous results, completion moves focus to the review
heading, and at phone widths the cards stack in reading order. “Unverified”
is written in text, not signaled by color alone.
