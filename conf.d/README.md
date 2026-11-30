# ── conf.d — the ACTIVE lab config ──────────────────────────────────

#

# nginx (official image) loads every *.conf in /etc/nginx/conf.d — this

# folder is bind-mounted there, so it must contain exactly ONE .conf at

# any time: biryani.conf.

#

# biryani.conf is GENERATED state, never committed (gitignored):

# make up seeds it from steps/01-round-robin.conf

# make step s=steps/04-….conf copies a step in, nginx -t, reload

#

# The steps themselves live in ../steps/.
