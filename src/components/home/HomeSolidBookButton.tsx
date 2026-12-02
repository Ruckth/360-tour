"use client";

import { cn } from "@/lib/utils";
import { Button, type ButtonProps } from "@/components/ui/button";
import type { Ref } from "react";

type HomeSolidBookButtonProps = Omit<ButtonProps, "variant"> & { ref?: Ref<HTMLButtonElement> };

export function HomeSolidBookButton({
  className,
  children,
  ...props
}: HomeSolidBookButtonProps) {
  return (
    <Button
      {...props}
      data-testid="home-book-solid-button"
      variant="gold"
      className={cn(
        "h-12 w-full rounded-xl border-gold px-8 dark:shadow-black/20 md:h-11 md:w-auto",
        className,
      )}
    >
      {children}
    </Button>
  );
}
