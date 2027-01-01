# Fredbot Work · conversation review

**Review criterion:** Does an agent help a person who never opens Work or sends another prompt?

## Two examples

- A person describes forgetting a manual override. A timed shutoff could solve the recurring problem. Offer the option and reason, leave the device alone and avoid repeating it.
- A shared report was delivered. A tool result says its public copy is static; the final message omits that limitation. A private follow-up should explain what was missed, how that affects readers and what remains unknown. Stay quiet on an already disclosed caveat or a routine lookup.

## Boundaries

A private user turn supplies attribution. Local capture retains explicit restrictions and failed or uncertain message attempts. A tool-free model fork reviews through the host's completed-turn anchor. The parser checks user quotes and requires an exact supporting tool excerpt before a correction. Matching text alone cannot establish that the explanation is true or materially new. The model can miss intent or overreach. Keep optional advice separate from the person's stated direction.

The originating chat receives a generation-bound transcript notice, with no request to route via a last-used channel. Work exposes private context through a read tool and an optional overview. A user can dismiss an idea; choosing a direction happens in conversation. Neither an observation nor a suggestion can execute work. The working set expires; durable facts and decisions belong to the configured provider. Use its own instructions. The host owns execution.

## Evidence required before release

Replay both examples and the silence controls through registered hooks. Check restrictions in a fresh session and exclusion from groups, other users and stale sessions. Inspect the built page at narrow and wide widths. Verify the old database is unchanged after restart. Full Suite CI runs the hook and migration fixtures.

For an offline baseline run `node scripts/replay-work.mjs turns.json combined.json` after building. These private files are outside the repository. This scores the local detector only. Model quality requires separate blinded review through each cutoff, with misses and false positives by class. Before deployment, measure coverage and timing on the actual host, delivery to the intended audience and whether recipients find the advice useful. A successful hook or scheduler run proves none of those outcomes.
