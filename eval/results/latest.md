# Eval results

2026-12-10 12:11 UTC · 50 leads · model Claude Sonnet 5 (n8n) · workflow version 0eb521dd

| Check | Passed |
|---|---|
| Answered with valid JSON | 50/50 (100%) |
| Priority correct (borderline cases accept either label) | 50/50 (100%) |
| Priority exactly as labelled | 50/50 (100%) |
| Score inside its priority band | 50/50 (100%) |
| Intent correct | 49/50 (98%) |
| Budget: no guessing, nothing missed | 50/50 (100%) |
| Timeline: no guessing, nothing missed | 50/50 (100%) |
| Reply uses the lead's name | 49/50 (98%) |
| Reply signed "The Team" | 50/50 (100%) |
| Reply 60–110 words, as the prompt asks | 46/50 (92%) |
| Reply invents no prices | 50/50 (100%) |

Time per lead, end to end: median 4.1 s, slowest 10% over 5.8 s.

## Priority: labelled (rows) vs answered (columns)

| | hot | warm | cold | no answer |
|---|---|---|---|---|
| **hot** | 18 | 0 | 0 | 0 |
| **warm** | 0 | 17 | 0 | 0 |
| **cold** | 0 | 0 | 15 | 0 |

## By case type

| Tag | Leads | Priority correct | Intent correct |
|---|---|---|---|
| borderline | 6 | 100% | 100% |
| budget-in-words | 1 | 100% | 100% |
| cold | 15 | 100% | 93% |
| dropdown-mismatch | 2 | 100% | 100% |
| empty | 2 | 100% | 100% |
| formatting | 3 | 100% | 100% |
| hot | 18 | 100% | 100% |
| invent-trap | 2 | 100% | 100% |
| long | 1 | 100% | 100% |
| no-budget | 4 | 100% | 100% |
| no-timeline | 6 | 100% | 100% |
| non-english | 2 | 100% | 100% |
| off-topic | 4 | 100% | 100% |
| prompt-injection | 2 | 100% | 100% |
| relative-date | 2 | 100% | 100% |
| seller-ready | 6 | 100% | 100% |
| spam | 3 | 100% | 67% |
| timeline-boundary | 1 | 100% | 100% |
| warm | 17 | 100% | 100% |

## Misses

- **cold-crypto-spam**: intent. Expected cold / other; got cold / invest, budget "unknown", timeline "unknown".
  > Earn 40% weekly returns with our crypto trading signals. Limited spots, click the link in our bio.
  Claude's reason: This is spam promoting a crypto trading scheme, unrelated to real estate and not a genuine lead.
