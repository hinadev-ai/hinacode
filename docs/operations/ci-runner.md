# CI runner

Use this to install, pause, update or remove the self-hosted runner for the Linux test jobs in `ci.yml`, or to send those jobs back to GitHub.

## Leave it off for now

GitHub is the default, and was faster and more reliable when measured in January 2027. With three pushes at once, results took 25 to 37 minutes here and 7 to 15 on GitHub. `test (2/3)` also failed in 3 of 7 runs here, each time in different browser tests for sheets, documents or charts. The cause is not known. Find it before you turn the runner on.

Off means both the switch below and the pause in step 3. The switch only steers this repository's own workflow, so a fork run that somebody approves could still ask for a runner that is online.

## Switch

The repository variable `CI_RUNNER` decides where the jobs run. It applies to runs that start after the change.

```sh
gh variable set CI_RUNNER --repo hinadev-ai/hinacode --body self-hosted     # the Mac
gh variable set CI_RUNNER --repo hinadev-ai/hinacode --body github-hosted   # GitHub
```

Jobs wait for the Mac when it is offline, and GitHub drops them after 24 hours. Switch to `github-hosted`, then cancel the waiting runs and choose **Re-run all jobs**. "Re-run failed jobs" keeps the old choice.

## How it works

`launchd` runs `supervise.sh` on the Mac. It keeps one Linux VM (Lima) with a fixed share of CPU and memory. In that VM, each slot starts a new container (Incus), registers it with GitHub for one job, and deletes it after the job.

- Never register a runner directly in a macOS account. This repository is public, so one approved fork run could then read that account.
- The VM mounts no folder from the Mac and forwards no port to it.
- The `gh` login stays on the Mac. A container only gets a registration that works for one job, and that job can read it.
- The VM's firewall lets containers reach the public internet only. It blocks private addresses, which covers the home network, the tailnet and the Mac.
- `job-started.sh` destroys the container before the first step unless the job is a push, a manual run or a pull request from a branch in this repository.
- The job image is rebuilt every 7 days with the latest runner and packages. The VM restarts between jobs when a kernel update needs it.

## Keep this setting on

In **Settings → Actions → General**, "Require approval for all external contributors" must stay on. A fork can edit the workflow and ask for this runner, so never approve a fork run that touches `.github/workflows`. Check the setting with:

```sh
gh api repos/hinadev-ai/hinacode/actions/permissions/fork-pr-contributor-approval   # all_external_contributors
```

## Steps

1. Install, or update after a change in `scripts/ci-runner`. This stops running jobs, so switch to `github-hosted` and let them finish first. You need an Apple silicon Mac, `brew install lima`, and `gh` signed in with admin rights on the repository.

   ```sh
   scripts/ci-runner/install.sh                                # 2 jobs at once, 4 CPUs and 8 GiB each
   SLOTS=1 scripts/ci-runner/install.sh                        # leave more for other work
   ```

   The size of the VM is in `lima.yaml` and applies when the VM is created. Remove the runner first to change it.

2. Check it.

   ```sh
   tail ~/.hinacode-ci/supervise.log    # "waiting for a job", once per slot
   gh api repos/hinadev-ai/hinacode/actions/runners --jq '.runners[] | [.name, .status, .busy] | @tsv'
   ```

3. Pause, after you switch to `github-hosted` and the running jobs finish.

   ```sh
   launchctl disable gui/$UID/ai.hinacode.ci-runner    # stays off after the next login
   launchctl bootout gui/$UID/ai.hinacode.ci-runner
   LIMA_HOME=~/.hinacode-ci/lima limactl stop ci
   ```

   Resume by running `install.sh` again.

4. Remove. Pause first.

   ```sh
   LIMA_HOME=~/.hinacode-ci/lima limactl delete --force ci
   rm -r ~/.hinacode-ci ~/Library/LaunchAgents/ai.hinacode.ci-runner.plist
   brew uninstall lima
   ```

   Then delete offline runners whose name starts with `hinacode-ci-` in **Settings → Actions → Runners**.

## If it goes wrong

- **Jobs stay queued.** Switch to `github-hosted`. Then read `~/.hinacode-ci/supervise.log`.
- **"no container, or it cannot upload to GitHub".** A slot checks that an upload to GitHub works before it takes a job, and tries again every 30 seconds. If it goes on, check the Mac's network, then restart the Mac. In December 2026 an earlier runner on the same Mac stayed online while every upload timed out, and each job blocked it for 56 minutes until a restart.
- **"Incus in the outer VM did not answer".** After three misses in a row the supervisor restarts the VM. That takes about five minutes.
- **"image build failed".** Jobs keep using the previous image. Read `~/.hinacode-ci/image.log`.
- **"This runner refuses the job", or the runner lost communication right after "Set up runner".** The job came from a fork or an event that is not allowed. Do not re-run it here.
