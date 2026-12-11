"use client";

import React from "react";
import { PanelProvider } from "@/store/PanelProvider";
import { Shell } from "@/components/Shell";
import { CommandPalette } from "@/components/CommandPalette";
import { ToastStack } from "@/components/ToastStack";

export default function PanelLayout({ children }: { children: React.ReactNode }) {
  return (
    <PanelProvider>
      <Shell
        overlays={
          <>
            <CommandPalette />
            <ToastStack />
          </>
        }
      >
        {children}
      </Shell>
    </PanelProvider>
  );
}
