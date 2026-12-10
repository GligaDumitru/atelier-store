"use client";

import { useActionState, type ReactNode } from "react";
import {
  createProductAction,
  updateProductAction,
  type ProductFormState,
} from "@/app/admin/products/actions";
import { LiveStatus } from "@/components/live-status";
import type { CategoryOption } from "@/lib/admin";
import { PRODUCT_LIMITS, type ProductField } from "@/lib/admin-core";

type Props = {
  categories: CategoryOption[];
  /** The form's starting values, as strings (price in dollars). */
  initial: Record<ProductField, string>;
} & (
  | { mode: "create" }
  | { mode: "edit"; productId: number; slug: string; version: string }
);

function submitLabel(pending: boolean, mode: Props["mode"]): string {
  if (pending) return "Saving…";
  return mode === "create" ? "Create product" : "Save changes";
}

/**
 * Create and edit form for a product. The server validates every field
 * again (src/lib/admin-core.ts); the browser checks here are only hints.
 * On edit the slug is shown, not submitted: it is fixed once a product
 * exists because carts and links use it.
 */
export function ProductForm(props: Props) {
  const [state, formAction, pending] = useActionState<
    ProductFormState,
    FormData
  >(props.mode === "create" ? createProductAction : updateProductAction, {});
  const values = state.values ?? props.initial;
  const errors = state.errors ?? {};

  // React resets a form after its action runs; remounting on each result
  // makes the inputs start from the values the server sent back.
  const field = (name: ProductField) => ({
    id: `product-${name}`,
    name,
    defaultValue: values[name],
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `product-${name}-error` : undefined,
  });

  const departments = [
    ...new Set(props.categories.map((category) => category.department)),
  ];

  return (
    <div className="flex flex-col gap-4">
      <form
        key={state.at ?? 0}
        action={formAction}
        noValidate
        className="flex flex-col gap-8"
      >
        {props.mode === "edit" && (
          <>
            <input type="hidden" name="id" value={props.productId} />
            <input
              type="hidden"
              name="version"
              value={state.version ?? props.version}
            />
          </>
        )}

        <fieldset className="flex flex-col gap-6">
          <legend className="heading-caps pb-4">Details</legend>
          <Field name="name" label="Name" error={errors.name}>
            <input
              {...field("name")}
              className="field__input"
              maxLength={PRODUCT_LIMITS.name}
              required
            />
          </Field>

          {props.mode === "create" ? (
            <Field
              name="slug"
              label="Slug"
              error={errors.slug}
              hint="Used in the product's address, e.g. woven-leather-tote. It can't be changed later."
            >
              <input
                {...field("slug")}
                className="field__input font-mono"
                maxLength={PRODUCT_LIMITS.slug}
                autoCapitalize="none"
                spellCheck={false}
                required
              />
            </Field>
          ) : (
            <div className="field">
              <span className="field__label">Slug</span>
              <p className="min-h-control content-center font-mono text-sm">
                {props.slug}
              </p>
              <p className="field__hint">Fixed: carts and links use it.</p>
            </div>
          )}

          <div className="grid gap-6 sm:grid-cols-2">
            <Field name="price" label="Price (USD)" error={errors.price}>
              <input
                {...field("price")}
                className="field__input tabular-nums"
                inputMode="decimal"
                required
              />
            </Field>
            <Field name="categoryId" label="Category" error={errors.categoryId}>
              <select
                {...field("categoryId")}
                className="field__input"
                required
              >
                <option value="">Choose a category</option>
                {departments.map((department) => (
                  <optgroup key={department} label={department}>
                    {props.categories
                      .filter((category) => category.department === department)
                      .map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </Field>
          </div>

          <Field
            name="description"
            label="Description"
            error={errors.description}
          >
            <textarea
              {...field("description")}
              className="field__input py-2"
              rows={4}
              maxLength={PRODUCT_LIMITS.description}
              required
            />
          </Field>
          <Field
            name="details"
            label="Details"
            error={errors.details}
            hint={`One per line, up to ${PRODUCT_LIMITS.details}.`}
          >
            <textarea
              {...field("details")}
              className="field__input py-2"
              rows={4}
            />
          </Field>
          <div className="grid gap-6 sm:grid-cols-2">
            <Field
              name="sizes"
              label="Sizes"
              error={errors.sizes}
              hint="Comma-separated, e.g. S, M, L. Leave empty for one size."
            >
              <input {...field("sizes")} className="field__input" />
            </Field>
            <Field
              name="tag"
              label="Tag"
              error={errors.tag}
              hint='Optional label, e.g. "New".'
            >
              <input
                {...field("tag")}
                className="field__input"
                maxLength={PRODUCT_LIMITS.tag}
              />
            </Field>
          </div>
        </fieldset>

        <fieldset className="flex flex-col gap-6">
          <legend className="heading-caps pb-4">Listing image</legend>
          <Field
            name="imageSrc"
            label="Image URL"
            error={errors.imageSrc}
            hint="An https://images.unsplash.com/ address."
          >
            <input
              {...field("imageSrc")}
              className="field__input"
              type="url"
              required
            />
          </Field>
          <Field
            name="imageAlt"
            label="Image description"
            error={errors.imageAlt}
          >
            <input
              {...field("imageAlt")}
              className="field__input"
              maxLength={PRODUCT_LIMITS.alt}
              required
            />
          </Field>
          <div className="grid gap-6 sm:grid-cols-2">
            <Field
              name="imageWidth"
              label="Width (px)"
              error={errors.imageWidth}
            >
              <input
                {...field("imageWidth")}
                className="field__input"
                inputMode="numeric"
                required
              />
            </Field>
            <Field
              name="imageHeight"
              label="Height (px)"
              error={errors.imageHeight}
            >
              <input
                {...field("imageHeight")}
                className="field__input"
                inputMode="numeric"
                required
              />
            </Field>
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-4">
          <button type="submit" className="btn btn-primary" disabled={pending}>
            {submitLabel(pending, props.mode)}
          </button>
        </div>
      </form>
      {/* Outside the keyed form: a remounted live region isn't announced. */}
      <LiveStatus
        message={state.message ?? ""}
        at={state.at ?? 0}
        className={`text-sm ${state.ok ? "text-ink" : "text-danger"}`}
      />
    </div>
  );
}

function Field({
  name,
  label,
  error,
  hint,
  children,
}: {
  name: ProductField;
  label: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={`product-${name}`} className="field__label">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`product-${name}-error`} className="text-xs text-danger">
          {error}
        </p>
      ) : (
        hint && <p className="field__hint">{hint}</p>
      )}
    </div>
  );
}
