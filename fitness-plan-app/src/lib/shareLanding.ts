let pendingToken: string | undefined;

export function rememberShareForSignIn(token: string) {
  pendingToken = token;
}

export function takeShareAfterSignIn() {
  const token = pendingToken;
  pendingToken = undefined;
  return token;
}
