# Code style

Rules for readable code in this repo. They are about structure, not formatting: Prettier owns
formatting, this file owns how code is split up and named. Both apply to every change.

## Rules

1. **One job per function.** A screen that fetches data, transforms it, holds state and renders
   several sections is four things. Split it: a hook for the data, a component per section, and
   the screen file that composes them.
2. **One declaration per line.** No `const [a, setA] = ..., [b, setB] = ...` chains, no two type
   declarations on one line.
3. **Name every shape.** An object literal that carries data (a lookup table, a field list, a
   request body) gets a named type. Types that are not trivial live in their own `types.ts`.
4. **No magic tuples.** `["monthlyPriceCents", "月払い 価格 $"] as const` becomes a typed list of
   objects with named properties.
5. **No string sniffing.** `key.includes("Cents")` to decide how a value is stored is a shape
   leak. Put the fact on the data: `unit: "cents" | "credits"`.
6. **Name the intermediate values.** Break long chains into `const` values with names. A reader
   should never have to count parentheses or hold three levels of nesting in their head.
7. **One decision per ternary.** Two or more nested ternaries become early returns in a named
   helper, or one small component per state.
8. **Keep the public import path.** A split screen keeps its entry file (`x/index.tsx`), so
   `import { X } from "./x"` and every existing call site stay unchanged.
9. **Hooks, helpers and components each get a file.** `use-*.ts` for hooks, plain `.ts` for pure
   functions, `.tsx` for components, one export per file where practical.
10. **A readability refactor changes no behaviour.** No renamed API fields, no copy edits, no new
    conditions, no formatting-only churn in files you did not otherwise touch.

## Layout used for a split screen

```
apps/web/src/admin-plan-sales/
  index.tsx            the screen: state, loading, one render per plan
  types.ts             the shapes the screen and the API agree on
  plan-sale-fields.ts  field list plus the pure conversions between form values and terms
  plan-sale-card.tsx   one plan's card
  publish-prompt.ts    the confirmation text
```

## Before / after

From `apps/web/src/admin-plan-sales.tsx`.

**Before** — the fields are untyped tuples, and the conversion reads the key string to learn what
kind of value it holds:

```tsx
const fields = [
  ["monthlyPriceCents", "月払い 価格 $"],
  ["monthlyCompareCents", "月払い 比較価格 $（任意）"],
  ["monthlyCredits", "月払い 毎月のクレジット"],
] as const;

const body = Object.fromEntries(
  fields.map(([k]) => [
    k,
    values[k] === "" ? null : k.includes("Cents") ? Math.round(Number(values[k]) * 100) : Number(values[k]),
  ]),
) as unknown as Terms;
```

**After** — the field says what it holds, and the conversion is a named function that validates
and converts in one place:

```ts
export type PlanSaleField = {
  key: PlanSaleFieldKey;
  label: string;
  unit: "cents" | "credits";
  optional: boolean;
};

export const PLAN_SALE_FIELDS: PlanSaleField[] = [
  { key: "monthlyPriceCents", label: "月払い 価格 $", unit: "cents", optional: false },
  { key: "monthlyCompareCents", label: "月払い 比較価格 $（任意）", unit: "cents", optional: true },
  { key: "monthlyCredits", label: "月払い 毎月のクレジット", unit: "credits", optional: true },
];

export function termsFromInputs(inputs: PlanSaleInputs): PlanSaleTerms {
  const stored = {} as Record<PlanSaleFieldKey, number | null>;
  for (const field of PLAN_SALE_FIELDS) {
    const value = inputs[field.key] ?? "";
    validate(field, value);
    stored[field.key] = toStoredValue(field, value);
  }
  return { currency: "usd", ...stored } as PlanSaleTerms;
}
```

The render code that uses it reads the same way: `PLAN_SALE_FIELDS.map((field) => ...)` and
`onChangeField(field.key, e.target.value)`, with no tuple positions and no key-string checks.
