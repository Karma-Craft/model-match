import { Schema } from "effect";

const compiles = (pattern: string) => {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
};

export const Pattern = Schema.String.check(
  Schema.makeFilter(compiles, { expected: "a valid regular expression" }),
);

export const PositiveInt = Schema.Int.check(
  Schema.isGreaterThan(0, { expected: "a whole number above 0" }),
);

/** An amount of one Resource, in that Resource's unit. */
export const Amounts = Schema.Record(
  Schema.String,
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0, { expected: "an amount of 0 or more" })),
);

/** A URL holds no credentials: only a SecretRef may point at a secret. */
const isHttpUrl = (value: string) => {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return false;
  const { username, password } = new URL(value);
  return username === "" && password === "";
};

export const HttpUrl = Schema.String.check(
  Schema.makeFilter(isHttpUrl, { expected: "an http or https URL without a username or password" }),
);

// A URL parser drops an empty query or fragment, and drops or escapes spaces, so check the text.
const takesPath = (value: string) => isHttpUrl(value) && !/[?#\s\p{Cc}]/u.test(value);

/** An HTTP URL that a path can be appended to. */
export const HttpBaseUrl = Schema.String.check(
  Schema.makeFilter(takesPath, {
    expected: "an http or https URL without a username, password, query, fragment or space",
  }),
);
