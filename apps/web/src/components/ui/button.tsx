// SPDX-FileCopyrightText: 2023 shadcn
// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: MIT
//
// shadcn/ui's Button (https://ui.shadcn.com, MIT), base-nova style, adapted to the design rules: a
// flat block, 36 px high by default (44 px under a finger) and 28 px small (44 there too), square corners; the
// action in the climate's colour, turning to ink under the pointer; links that are always
// underlined. The focus outline is the site's own (`globals.css`).

import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

const variants = cva(
  "group/button inline-flex shrink-0 items-center justify-center border border-transparent text-sm whitespace-nowrap transition-colors select-none motion-reduce:transition-none disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-primary font-heading font-semibold text-primary-foreground hover:bg-foreground hover:text-background",
        outline:
          "border-input bg-transparent font-medium text-foreground hover:border-foreground hover:bg-muted aria-expanded:bg-muted",
        ghost:
          "font-medium text-foreground hover:bg-muted aria-expanded:bg-muted aria-pressed:bg-highlight-soft aria-pressed:text-foreground",
        destructive:
          "border-destructive bg-transparent font-medium text-destructive hover:bg-destructive hover:text-background",
        link: "h-auto px-0 font-normal text-foreground underline decoration-highlight decoration-2 underline-offset-4 hover:decoration-3",
      },
      size: {
        default:
          "h-9 gap-2 px-4 pointer-coarse:h-11 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3",
        sm: "h-7 gap-1.5 px-2.5 pointer-coarse:h-11 text-[0.8125rem] has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3.5",
        icon: "size-9 pointer-coarse:size-11",
        "icon-sm": "size-7 pointer-coarse:size-11 [&_svg:not([class*='size-'])]:size-3.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/** The classes of a button, for a link that looks like one. Merged here: the outline's border would
 * otherwise lose to the transparent one of the base. */
const buttonVariants = (props?: VariantProps<typeof variants>) => cn(variants(props));

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof variants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(variants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
