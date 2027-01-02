# Eval results

Each prompt ran once per model, so a difference of one or two replies means little. The models are `claude-sonnet-5-6` and `gpt-6.2-sol`. Each model judged the other's screenshots. "Baseline" is the same prompt without the guide.

We ran the pilot on 2026-12-27 with a guide of 2,130 characters. Round 2 ran later that day with 2,937 characters, after we changed how the guide treats several questions and table columns and added media. It reran the affected prompts and 6 media prompts, so its scores do not replace the pilot's.

## Pilot: 20 prompts per model, 6 of them also as baseline

| Measure                             | Claude, guide   | GPT, guide      | Claude, baseline | GPT, baseline   |
| ----------------------------------- | --------------- | --------------- | ---------------- | --------------- |
| Picks UI or text as expected        | 16/20           | 17/20           | 2/6              | 2/6             |
| UI runs                             | 10/10           | 11/11           |                  |                 |
| Controls that change something      | 38/38           | 43/43           |                  |                 |
| Offers a reply when asked to choose | 2/2             | 2/2             |                  |                 |
| Computed answer is right            | 3/3             | 3/3             |                  |                 |
| No axe violations                   | 10/10           | 11/11           |                  |                 |
| Fits at 360 px                      | 10/10           | 11/11           |                  |                 |
| Judge agrees with UI or text        | 17/20           | 17/20           | 2/6              | 2/6             |
| Judge's look score, 1 to 5          | 3.9             | 3.5             | 3.5              | 3.0             |
| Tokens in / out                     | 98,891 / 13,995 | 404,635 / 5,019 | 25,177 / 5,611   | 384,405 / 3,842 |

## Round 2: 14 prompts per model, 2 of them also as baseline

| Measure                             | Claude, guide   | GPT, guide      | Claude, baseline | GPT, baseline |
| ----------------------------------- | --------------- | --------------- | ---------------- | ------------- |
| Picks UI or text as expected        | 14/14           | 14/14           | 0/2              | 0/2           |
| UI runs                             | 13/13           | 13/13           |                  |               |
| Controls that change something      | 35/35           | 34/34           |                  |               |
| Offers a reply when asked to choose | 4/4             | 4/4             |                  |               |
| Computed answer is right            | 1/1             | 1/1             |                  |               |
| No axe violations                   | 12/13           | 13/13           |                  |               |
| Fits at 360 px                      | 13/13           | 13/13           |                  |               |
| Judge agrees with UI or text        | 14/14           | 13/14           | 0/2              | 0/2           |
| Judge's look score, 1 to 5          | 4.0             | 3.6             | 3.0              | 3.0           |
| Tokens in / out                     | 72,795 / 11,361 | 430,568 / 4,652 | 8,458 / 1,765    | 37,498 / 161  |

## Rescoring

The first version of the scoring counted a reply that never appeared on screen as accessible and as fitting. It now counts only replies that drew every block. We rendered and scored all 84 saved replies again without new model calls. All 47 with UI had drawn every block, and no number changed.

The judge scored screenshots taken before blocks had the "Made by the agent" label.
