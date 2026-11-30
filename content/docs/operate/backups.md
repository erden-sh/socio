---
title: 'Backup and restore'
description: 'Recover the database and its matching data, objects and keys together.'
---

## What a backup contains

Socio metadata is in `DATABASE_PATH`; personal datasets and encrypted files live under `USER_DATA_DIR` or configured object storage. A usable snapshot pairs the database with userdata from the same backup run. Computer volumes are separate and need their own recovery scope.

The built backup command is:

```sh
node dist/server/server/backup/backup-cli.js
```

Run it in the actual app environment with the intended paths and storage credentials. `pnpm run backup` invokes the same built CLI from a source checkout that has been built. It can write local and off-site data; it is not a read-only status check.

Successful runs produce `company-brain-YYYYMMDD-HHMMSS.sqlite.sealed` and matching `userdata-YYYYMMDD-HHMMSS/` in `BACKUP_DIR`. The database uses SQLite's backup API and is integrity checked. Datasets are copied as databases and files remain encrypted. With object storage, the run snapshots its mirrored objects beneath that userdata directory's `objects/` area. Retention prunes old successful pairs after completion.

## Sealed local backups and retention

With `DATA_ENCRYPTION_KEY` set, the database copy and each dataset copy (`userdata-…/<user>/datasets/<id>.sqlite.sealed`) are sealed under the data key after their integrity check, in the same format as the off-site copy. The backup volume then holds no plaintext database, and the off-site copy sends these files as stored. The backup the migrations take at startup is sealed the same way.

| Setting             | Default                | What it does                                                                                           |
| ------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `BACKUP_LOCAL_KEEP` | `3`                    | Runs kept in `BACKUP_DIR` (database copy and userdata pair).                                           |
| `BACKUP_KEEP`       | `14`                   | Snapshots kept off-site.                                                                               |
| `BACKUP_LOCAL_SEAL` | `true` with a data key | `false` keeps writing plaintext `….sqlite` copies. `true` without `DATA_ENCRYPTION_KEY` stops startup. |

Plaintext backups taken before sealing still list, prune and restore. They roll off with `BACKUP_LOCAL_KEEP`. To seal them in place now, run this in the app environment (the app can keep running):

```sh
node dist/server/server/backup/backup-cli.js seal-local           # lists what it would seal
node dist/server/server/backup/backup-cli.js seal-local --apply   # seals them
```

It takes the backup lock, so no backup runs meanwhile. Each `company-brain-….sqlite` and each dataset copy in the `userdata-…` runs is sealed beside itself, opened again into scratch and compared byte for byte. Only then does the sealed file take its name and the plaintext go. A file that fails the check keeps its plaintext, is named in the output and makes the command exit 1.

After rotating the data key, keep the old one as `DATA_ENCRYPTION_KEY_PREVIOUS` while local or off-site backups sealed under it remain.

## Verify and record

Check the command outcome and backup status, then record the exact source deployment, database and userdata suffix, sizes and hashes. Inventory individual files and applicable object snapshot data; a database hash does not prove that its userdata exists. Verify the off-site upload outcome separately from local success. Keep keys outside the backup, and test that the recovery environment can open the retained data.

Do not regard a hot file copy of SQLite alone as a consistent full backup. Use the application's backup operation or a documented stopped-service snapshot, and coordinate additional writes if your acceptance/recovery process requires a quiescent point.

## Restore as a controlled operation

1. Stop writers, including the app and any separate service that can modify the affected storage.
2. Retain the current database, WAL/SHM and userdata for investigation; do not overwrite the only copy.
3. Restore the selected database to `DATABASE_PATH` and its matching userdata contents to `USER_DATA_DIR`. `backup-cli open <backup> <output>` does both: a sealed database copy opens into the file `<output>`, a plaintext one from before sealing is copied as it is, and a `userdata-…` directory is copied into the new directory `<output>` with its sealed datasets opened. It needs `DATA_ENCRYPTION_KEY` (or the key the backup was sealed under as `DATA_ENCRYPTION_KEY_PREVIOUS`) and says which key id a backup needs when it has neither.
4. Restore snapshot object keys to the correct bucket/tenant where applicable; the `objects/` mirror is not ordinary local userdata.
5. Restore the matching keys and compatible service images, start, and verify schema, integrity, health and an owned user workflow.

A restore drill checks recoverability without replacing the live database. The configured continuous-copy drill validates database restores; it does not by itself prove full userdata, object or computer recovery.

## Off-site and continuous copies

The CLI's `open <backup> <output>` also opens the off-site copy's sealed files, and `fetch-ltx <directory> [lineage]` to retrieve a configured continuous-copy lineage for Litestream. They require the appropriate data key and off-site settings. Treat plaintext outputs as private recovery artifacts. Continuous database replication is additional protection, not a replacement for paired userdata and object snapshots. See [Storage](/docs/operate/storage) and [Secrets](/docs/operate/secrets).
