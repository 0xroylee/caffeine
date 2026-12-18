---
name: Task compliance
description: Did the change deliver what the confirmed brief asked for, and only that?
scopeMode: task
labels:
  - value: compliant
    score: 1
    description: The change meets every acceptance check in the brief and adds nothing the brief did not ask for.
  - value: partial
    score: 0.5
    description: The change meets some acceptance checks, or adds work the brief did not ask for.
  - value: non_compliant
    score: 0
    description: The change does not deliver the outcome in the brief.
passingScore: 1
samplingRate: 25
---
Compare the reviewed diff with the confirmed brief.

1. List each acceptance check in the brief. For each one, quote the part of the diff or the check output that meets it, or say that nothing does.
2. List every changed file that no acceptance check needs. Leave out generated files and lockfiles that a required change produced.
3. Judge from the brief and the diff. Do not rely on how the pull request describes itself.

Return `compliant` when every acceptance check is met and no unrequested work was added. Return `partial` when only some checks are met or unrequested work was added. Return `non_compliant` otherwise.
