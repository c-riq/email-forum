# Apps Script for instances on Gmail

Where the forum address is a Google Workspace mailbox, an Apps Script forwards its mail to the instance's webhook. `Code.gs` is the same for every instance. Each instance's settings are in `config/instances/<id>/apps_script/Config.gs`. Change them there, then copy the file into the script, so the repo always holds what runs.

## Setup

1. In Gmail, as the account that receives the forum address, add a filter `to:<forum address>` that applies the instance's `label` from `Config.gs`.
2. At [script.google.com](https://script.google.com), create a project with two files, `Code.gs` and `Config.gs`, with the contents of these files.
3. Services > + > Gmail API, identifier `Gmail`.
4. Project Settings > Script properties: `WEBHOOK_TOKEN`, set to `terraform output -raw api_key`, run in `infra/` with the instance's workspace selected.
5. Triggers > Add trigger: `forwardEmailsToS3`, time-driven, every minute.

Run `forwardEmailsToS3` once by hand to grant the permissions. It marks each forwarded thread with `processedLabel` and retries the others on the next run.

The script skips mail that does not have the forum address in `To`. A copy in `Cc` does not count. The webhook checks the DKIM-signed `To` again before it publishes anything.
