// Deployment settings.
//
// IMPORT_SERVER: where Ultimate Guitar links are fetched. Leave empty when the
// app is served by server.js or deployed to Vercel (both provide /api/ug on
// the same address). On a static host such as GitHub Pages, set it to an
// endpoint that does provide it, e.g. 'https://your-app.vercel.app/api/ug'.
// Users can still override it under "Import server" in the import sheet.
export const IMPORT_SERVER = '';

// Sync across devices (Supabase). Fill these in from your Supabase project:
// Project Settings → API → Project URL, and the "anon" / publishable key. The key
// is meant to be public; what protects each person's songs are the Row Level
// Security rules in supabase/schema.sql. Leave empty to turn sync off.
export const SUPABASE_URL = 'https://xinpvtkocoazdwoukziz.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_Fe7U4eSUUickiYXamcTgTw_cppdhKu0';
// true once Google is enabled under Authentication → Sign In / Providers
export const SUPABASE_GOOGLE = false;
