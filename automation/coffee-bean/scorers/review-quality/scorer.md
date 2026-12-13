---
name: Review quality
description: Did the independent review back each blocker with evidence and a correction?
workers:
  - review
labels:
  - value: evidenced
    score: 1
    description: Every blocker names a location, the requirement, behavior or repository rule it breaks, and a correction.
  - value: vague
    score: 0.5
    description: The blockers point at real problems but lack a location, the broken rule or a correction.
  - value: unsupported_or_missed
    score: 0
    description: A blocker has no evidence behind it, or the review passed a change with a defect the diff shows.
passingScore: 1
samplingRate: 25
---
Read the reviewer's final report next to the frozen diff and the confirmed brief.

1. For each blocker, check that it names a file and line, says which requirement, behavior or repository rule is broken, and proposes a correction.
2. A preference with no broken rule belongs in the advisory findings. Count it against the review only when it was raised as a blocker.
3. Look for a defect in the diff that breaks an acceptance check in the brief and that the review did not report.

Return `evidenced` when every blocker passes step 1 and step 3 finds nothing. Return `vague` when the blockers are real but incomplete. Return `unsupported_or_missed` when a blocker has no evidence or step 3 finds a missed defect.
