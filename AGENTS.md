# Repository instructions

## Keep the README current

For every future change, review `README.md` and update affected feature
explanations, navigation/names, setup commands, build targets, storage behavior,
requirements, and limitations in the same task. Do not ship a feature addition,
removal, or rename with an outdated README.

Describe the current implementation. Distinguish hosted and downloaded behavior,
and keep unavailable collections and unverified capabilities clearly identified;
do not present plans, targets, or passing builds as completed features. Keep the
README focused on how to use the app, linking detailed technical guides where
appropriate.

## Merge and publish finished work

When a requested change is finished and tested, take it all the way to the live
website without asking again:

1. Commit it, push the branch, and open a pull request into `main`.
2. Wait for the automated Codex review, usually 2 to 3 minutes. Check each
   finding against the code and fix the real ones.
   If Codex can't review, such as when its usage limit is reached, merge anyway
   once everything else passes, and say in the pull request that Codex didn't
   review it.
3. Fix any failing check or test the change caused. If a failure is already on
   `main`, say so in the pull request.
4. Squash-merge into `main`. This publishes the website.
5. Confirm that the **Deploy GitHub Pages** run succeeds and that the
   [live site](https://stiwarilbj.github.io/Arc-Shot-Evaluator/) works with the
   change.

Leave no pull request from the task open. Ask before merging or closing one that
came from other work.
