# Secrets and obligations

Before the first night the Storyteller records the secret setup: the Demon's
bluffs, the red herring, and the information some characters must be given. Each
obligation shows a checkmark once its answer is legal for the script in play.

## Sub-features

- `secrets-open` reaches `/secrets` from the setup flow.
- `secrets-bluffs` chooses the Demon bluffs.
- `secrets-herring` names the Fortune Teller's red herring.
- `secrets-obligation` records a character's given answer.
- `secrets-checkmark` marks an obligation done only when the pinned rule allows
  the answer, including the Spy registration case.

## How to get to it (user POV)

- From setup, choose "Секреты" (or open `/secrets` directly).
- Fill each listed obligation; the checkmark updates as the answer becomes legal.

## Driving it with the browser harness

Preconditions:

- A dealt game whose script contains the obligations under test. The
  `secrets-checks` case deals `washerwoman, chef, soldier, saint, spy, imp`.

- **Open.** Navigate to `/pocket/secrets`. The obligation list renders.
- **Unanswered.** Read `[data-obligation="washerwoman"]`. It contains `○`, so the
  obligation is not done.
- **Not-in-play without the Spy.** Record `setSetupInfo` for the Washerwoman with
  an absent role and a pair that holds no Spy. The checkmark stays `○`.
- **Real role with a fitting pair.** Record the Chef with a pair that includes
  the Chef. The checkmark becomes `✓`.
- **Spy registration.** Record the absent role with a pair that includes the
  Spy. The checkmark becomes `✓`, because the Spy may register as that role.
- **Proof.** `node .omp/skills/verify-grimoria/verify.ts focused secrets-checks`
  passes and `evidence.json` records `browser-secrets-checks` with exit code 0.
  The check's own assertions are the proof; a pass prints only its name.

## Gotchas

- The checkmark is the app's legality check, not a rule verdict; a legal answer
  can still be a false one for a drunk or poisoned character.
- The reply is dispatched as `setSetupInfo`; the screen reads the published
  snapshot, so wait for the label to change rather than for the click.
- A script without the Spy forbids the not-in-play answer; do not reuse a fixture
  that includes the Spy for that negative case.
- `/secrets` refuses to leave while an obligation is unanswered; that block is a
  feature, not a navigation bug.
