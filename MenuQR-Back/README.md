# MenuQR Back End

## Configuration and database migration

Set `JWT_SECRET` before starting the server. Startup fails when it is missing.

Before deploying the tenant-ownership changes, run
`migrations/001_add_restaurant_ownership.sql` against the application database.
The migration intentionally leaves existing menus, sections, clients, and
orders without an owner; authenticated endpoints do not expose those rows.
Assign each existing row to its verified restaurant before restoring access.
Do not infer ownership from row IDs or timestamps.

The migration is not run automatically by the server, and no production
database is modified by this repository change.
