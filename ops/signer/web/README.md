# Web server side

These run on the web server. They never hold or open a signing key, except `export-old-keys.py`, which encrypts old keys on their way out.

1. **Private link:** the web server is `10.77.0.1`. Its firewall lets in the link only from the signing host's address. New connections through the link are denied, except the two below.
2. **Keeper's database login:** `keeper-db-access.sh create DATABASE_NAME OUTPUT_FILE` makes it. After the `worker_status` table exists, run `keeper-db-access.sh grants DATABASE_NAME`. Put these lines in `pg_hba.conf`, above the general `host` lines, then reload Postgres and check that `pg_hba_file_rules` has no errors:

   ```
   host  DATABASE_NAME  signer_keeper  127.0.0.1/32  scram-sha-256
   host  all            signer_keeper  0.0.0.0/0     reject
   host  all            signer_keeper  ::/0          reject
   ```

   `marque-db-link.socket` listens on the link only, and the firewall lets only the signing host use it: `ufw insert 1 allow in on wg-marque from 10.77.0.2 to 10.77.0.1 port 5433 proto tcp`.
3. **Old keys:** encrypt them with `export-old-keys.py` to the public key that `setup.sh` prints. `serve-old-keys.sh start FILE` offers the encrypted file to the signing host only, and `serve-old-keys.sh stop` ends that. After a successful import, delete the encrypted file here too.
