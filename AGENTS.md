# QOP

- Questions are read-only: when asked a question rather than given an instruction, answer without editing files and ask before making changes.
- Killing processes: never use `pkill -f`, `pgrep | kill`, or name/path matching. Only kill a PID you started or the port listener from `lsof -nP -iTCP:<port> -sTCP:LISTEN -t` after verifying `cwd` with `lsof -a -p <pid> -d cwd -Fn` (`kill` before `kill -9`).
- Check the `expo` version in `mobile/package.json` when referencing Expo docs.
