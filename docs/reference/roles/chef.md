# Chef

- Role id: `chef`
- Team: Townsfolk
- Scenario: Trouble Brewing
- Setup: none
- Reminder tokens: none
- Wakes: first night only
- First-night prompt: Give a finger signal.
- Pinned source: [Chef r3193](https://wiki.bloodontheclocktower.com/index.php?title=Chef&oldid=3193)
- Local snapshot: `docs/official/wiki/Chef.r3193.wikitext`

## Ability

> You start knowing how many pairs of evil players there are.

## Clarifications

- The Chef knows if evil players are sitting next to each other.
- On the first night, the Chef learns exactly how many pairs of evil players there are in total. A pair is two players, but one player may be a part of two pairs. So, two players sitting next to each other is one pair. Three players sitting next to each other is two pairs. Four players sitting next to each other is three pairs. And so on.
- The Chef detects evil Travellers just like other character types, but only if those Travellers joined the game before the Chef acts.

## How to Run

During the first night, wake the Chef. Show the Chef fingers ('0, 1, 2, etc.') equaling the number of pairs of neighboring evil players. Put the Chef to sleep.

## Examples

- No evil players are sitting next to each other. The Chef learns a "0".
- The Imp is sitting next to the Baron. Across the circle, the Poisoner is sitting next to the Scarlet Woman. The Chef learns a "2".
- An evil Scapegoat is sitting between the Imp and the Scarlet Woman. Across the circle, the Poisoner and the Baron are sitting next to each other. The Chef learns a "3".
- The Recluse is sitting between the Imp and the Poisoner. The Chef learns a "1". Here, the Recluse is registering as evil for the Imp-Recluse pair, but as good for the Poisoner-Recluse pair.
