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

const isHttpUrl = (value: string) => /^https?:\/\//i.test(value) && URL.canParse(value);

export const HttpUrl = Schema.String.check(
  Schema.makeFilter(isHttpUrl, { expected: "an http or https URL" }),
);
