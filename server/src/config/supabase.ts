import { createClient } from "@supabase/supabase-js";
import { createGuardedFetch } from "./testDatabaseGuard";

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseServiceRoleKey) {
  throw new Error(
    "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables"
  );
}

// Tests can never reach production through this client: see testDatabaseGuard.
export const supabase = createClient(supabaseUrl, supabaseServiceRoleKey, {
  global: { fetch: createGuardedFetch("the GrowLink database") }
});
