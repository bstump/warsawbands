/// <reference types="astro/client" />
/// <reference types="@astrojs/cloudflare/types.d.ts" />

declare namespace App {
  interface Locals {
    user: { id: number; email: string; name: string; role: 'admin' | 'editor' } | null;
  }
}
