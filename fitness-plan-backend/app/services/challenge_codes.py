"""Human-readable, cryptographically random challenge codes."""
from secrets import choice
from string import ascii_uppercase

def new_code() -> str:
    return "".join(choice(ascii_uppercase) for _ in range(6))
