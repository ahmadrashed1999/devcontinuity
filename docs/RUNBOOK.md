# Operations runbook (server mode on AWS)

For the people who run a company's DevContinuity instance. It assumes the Terraform in
[`infra/aws`](../infra/aws) and the names it creates: `<name>` is the `name` variable (for example
`devcontinuity`). Commands use the AWS CLI; set `AWS_REGION` first.

## What holds data

| Data | Where | Backup |
| --- | --- | --- |
| Everything structured: people, sessions and events, organization, audit, settings, encrypted secrets | RDS Postgres `<name>` | Automated backups, 14 days, point-in-time restore; final snapshot on delete |
| Office files | S3 bucket `<name>-files-…` | Versioning: every earlier version of every file |
| Data folder: handoffs, knowledge, archives, worktrees | EFS `<name>-data` | AWS Backup, daily |
| App secret: `DATABASE_URL`, `DEVCONTINUITY_API_TOKEN`, `DEVCONTINUITY_VAULT_KEY` | Secrets Manager `<name>/app` | 7-day recovery window on delete |
| Runner secret: AI provider keys, git token | Secrets Manager `<name>/runner` | 7-day recovery window on delete |

All of it is encrypted with the KMS key `alias/<name>-data`. **Never schedule that key for
deletion**: without it, the database, the files and every backup become unreadable.

Keep a copy of `DEVCONTINUITY_VAULT_KEY` somewhere outside AWS (your password manager). Restoring
the database without the vault key it was written with loses the stored AI provider keys and
webhook URLs (people can re-enter them; nothing else is lost).

## Restore the database to a point in time

Use this after data was deleted or damaged by mistake. It creates a new database and leaves the
current one untouched until you switch.

1. Pick the time just before the problem (UTC). Restore to a new instance:

   ```sh
   aws rds restore-db-instance-to-point-in-time \
     --source-db-instance-identifier <name> \
     --target-db-instance-identifier <name>-restore \
     --restore-time 2026-12-15T08:00:00Z \
     --db-subnet-group-name <name> \
     --vpc-security-group-ids <db security group id> \
     --kms-key-id alias/<name>-data
   aws rds wait db-instance-available --db-instance-identifier <name>-restore
   ```

2. Stop writes, so nothing lands in the old database while you switch:

   ```sh
   aws ecs update-service --cluster <name> --service <name>-worker --desired-count 0
   aws ecs update-service --cluster <name> --service <name>-web --desired-count 0
   ```

3. In Secrets Manager, edit `<name>/app` and change the host in `DATABASE_URL` to the new
   instance's endpoint (`aws rds describe-db-instances --db-instance-identifier <name>-restore`).
4. Start the services again (`--desired-count` back to your usual values, with
   `--force-new-deployment`). The web service applies any pending migrations when it starts.
5. Check: sign in, open a few sessions, look at **Audit** for the last expected entries.
6. Keep the old instance until you are sure, then take a final snapshot and delete it. To make
   Terraform manage the restored instance, rename it to `<name>` (rename the old one first) or
   import it with `terraform import aws_db_instance.db <name>`.

To restore a single person's or project's data instead, restore to a new instance as above, connect
to it with `psql`, export the rows you need and insert them into the live database. Do not point
the app at two databases.

## Restore office files (S3)

Every overwrite or delete keeps the earlier version.

```sh
aws s3api list-object-versions --bucket <bucket> --prefix office/<role>/<file>
aws s3api copy-object --bucket <bucket> --key office/<role>/<file> \
  --copy-source "<bucket>/office/<role>/<file>?versionId=<version id>"
```

A deleted file has a *delete marker* as its latest version; delete the marker
(`aws s3api delete-object --bucket <bucket> --key … --version-id <marker id>`) to bring the file
back.

## Restore the data folder (EFS)

1. In **AWS Backup → Protected resources**, choose the file system and the recovery point.
2. Restore to a **new directory** in the same file system (the console's *Restore to directory*
   option). It appears as `aws-backup-restore_<timestamp>` at the file system root.
3. Copy back what you need from inside a running web task
   (`aws ecs execute-command … --command "sh"`), for example
   `cp -a /data/../aws-backup-restore_*/devcontinuity/handoffs/<file> /data/handoffs/`.

## Disaster recovery

| Event | Impact | Recovery |
| --- | --- | --- |
| One web or worker task stops | None: ECS replaces it; other copies keep serving | Automatic |
| One Availability Zone fails | Short pause while RDS fails over (Multi-AZ, about 1–2 minutes) | Automatic |
| Data deleted by mistake | Data lost after the chosen restore time | Point-in-time restore (above). Recovery point: about 5 minutes |
| Region outage | Service down | Restore in another region from copied snapshots (below). Plan for hours |
| KMS key disabled or scheduled for deletion | Everything unreadable | Re-enable the key, or cancel deletion within the 30-day window. There is no other way back |

For a cross-region plan, copy snapshots daily to a second region with AWS Backup (a copy rule
with a KMS key in that region) and keep the Terraform variables for a second deployment. In that
region: apply the Terraform with the same `name`, restore the database from the copied snapshot
over the empty one (step 1 above, from a snapshot), copy the vault key into the new app secret, push
the image and point DNS at the new load balancer.

Test the restore twice a year: restore to `<name>-restore`, point a staging copy at it, sign in.

## Rotate the break-glass API token

`DEVCONTINUITY_API_TOKEN` is the emergency admin bearer token. Rotate it when someone who knew it
leaves, or yearly.

1. Generate a new value: `openssl rand -hex 32`.
2. Edit `DEVCONTINUITY_API_TOKEN` in the `<name>/app` secret.
3. Restart both services (`aws ecs update-service … --force-new-deployment`). Old copies keep
   accepting the old token until they are replaced (a few minutes).
4. Update any automation that uses it. Every use is recorded in the audit trail as `break-glass`.

Personal API tokens and connector tokens are revoked by their owner in **Settings → API tokens**,
or by an admin disabling or deleting the person.

## Rotate OIDC client secrets

- **Load balancer sign-in (ALB)**: create a new client secret in your identity provider, set
  `oidc_client_secret` in your Terraform variables and run `terraform apply`. Then delete the old
  secret in the identity provider. Signed-in people stay signed in.
- **App-level OIDC**: put the new value in `DEVCONTINUITY_OIDC_CLIENT_SECRET` in the app secret and
  restart both services. Sign-ins that started before the restart fail once and work on retry.

## Rotate the vault key

The vault key encrypts AI provider keys, webhook URLs and OIDC state cookies stored in the
database. `npm run vault:rekey` re-encrypts every stored secret in one transaction: if any value
does not decrypt with the old key, nothing changes.

1. Generate the new key: `openssl rand -base64 32`. Save it in your password manager.
2. Stop both services (desired count 0, as in the restore steps): a copy still holding the old key
   would fail to read secrets after the switch.
3. Run the rekey as a one-off task, with both keys in the environment (never on a command line):

   ```sh
   aws ecs run-task --cluster <name> --launch-type FARGATE --task-definition <name>-worker \
     --network-configuration "awsvpcConfiguration={subnets=[<private subnet>],securityGroups=[<app sg>]}" \
     --overrides '{"containerOverrides":[{"name":"worker","command":["node","node_modules/tsx/dist/cli.mjs","scripts/vault-rekey.ts"],
       "environment":[{"name":"DEVCONTINUITY_VAULT_KEY_OLD","value":"<old>"},{"name":"DEVCONTINUITY_VAULT_KEY_NEW","value":"<new>"}]}]}'
   ```

   Its log (CloudWatch, stream prefix `worker`) ends with `Re-encrypted N secret(s).` A run-task
   override is visible to anyone who can describe the task. If that matters, put both keys in a
   temporary secret, reference it with `secrets` in a copy of the task definition, and delete it
   afterwards.
4. Put the new key in `DEVCONTINUITY_VAULT_KEY` in `<name>/app`, then start both services.
5. Check **Settings → AI providers**: *Test* on a provider must succeed.

If step 3 fails, nothing was changed: start the services again with the old key.

## Moving an existing deployment to the KMS key

Deployments created before the KMS key used AWS-managed keys. RDS and EFS cannot change their key in
place, so `terraform plan` stops with an error (`prevent_destroy`) instead of replacing them. S3,
Secrets Manager and CloudWatch Logs switch in place: new data uses the new key.

1. Apply only the key first: `terraform apply -target=aws_kms_key.data -target=aws_kms_alias.data`.
2. Database: stop both services, take a snapshot, copy it with the new key, restore from the copy:

   ```sh
   aws rds create-db-snapshot --db-instance-identifier <name> --db-snapshot-identifier <name>-pre-kms
   aws rds wait db-snapshot-available --db-snapshot-identifier <name>-pre-kms
   aws rds copy-db-snapshot --source-db-snapshot-identifier <name>-pre-kms \
     --target-db-snapshot-identifier <name>-kms --kms-key-id alias/<name>-data
   aws rds wait db-snapshot-available --db-snapshot-identifier <name>-kms
   aws rds modify-db-instance --db-instance-identifier <name> --new-db-instance-identifier <name>-old --apply-immediately
   aws rds restore-db-instance-from-db-snapshot --db-instance-identifier <name> \
     --db-snapshot-identifier <name>-kms --db-subnet-group-name <name> \
     --vpc-security-group-ids <db security group id> --multi-az
   ```

   Then `terraform state rm aws_db_instance.db` and
   `terraform import aws_db_instance.db <name>`. The endpoint stays the same because the
   identifier is the same.
3. File system: create a new EFS with the key (remove the old one from the state with
   `terraform state rm aws_efs_file_system.data aws_efs_mount_target.data aws_efs_access_point.data aws_efs_backup_policy.data`,
   then `terraform apply`), and copy the data across with AWS DataSync or from a task that mounts
   both file systems.
4. `terraform apply` for the rest, start the services, check, then delete `<name>-old` and the old
   file system after a few days.

## Routine checks

- Weekly: CloudWatch metrics `Errors` and `QueueDepth`; **Audit** for unexpected `break-glass` use.
- Monthly: **Costs** page; the department budget alerts arrive by themselves at 80% and 100%.
- After every upgrade: the web service logs `migrate deploy` success; `/api/health` answers `ok`.
