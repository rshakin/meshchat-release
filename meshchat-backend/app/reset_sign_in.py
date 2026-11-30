"""Last resort when both the password and the recovery code are lost. Run on the server:

    docker compose exec meshchat /app/.venv/bin/python -m app.reset_sign_in

It switches sign-in off and signs every device out. Messages, contacts and settings are not
touched. It takes effect at once; switch sign-in on again from Settings, Security.
"""

from app.signin import signin


def main() -> None:
    path = signin.path
    if not path.exists():
        print(f"Sign-in is already off (there is no {path})")
        return
    for file in (path, path.with_name(f"{path.name}-journal")):
        file.unlink(missing_ok=True)
    print(f"Sign-in is off. Removed {path}")


if __name__ == "__main__":
    main()
