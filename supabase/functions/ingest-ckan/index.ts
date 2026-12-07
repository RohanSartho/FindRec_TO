import { createClient } from "jsr:@supabase/supabase-js@2";

const CKAN_BASE = "https://ckan0.cf.opendata.inter.prod-toronto.ca";
const UPSERT_CHUNK = 500;  // max rows per upsert call

// ─── Helpers ────────────────────────────────────────────────────────────────

/** CKAN serializes Python None as the string "None". Normalize to JS null. */
function nullify(val: any): any {
  if (val === "None" || val === "null" || val === "") return null;
  return val ?? null;
}

/** Normalize a raw CKAN "Status / Information" string to a canonical value. */
function normalizeStatus(raw: string | null): string | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (lower.includes("waitlist") || lower.includes("wait list")) return "Waitlist Available";
  if (lower.includes("full")) return "Full";
  if (lower.includes("cancel")) return "Cancelled";
  if (lower.includes("started") || lower.includes("in progress")) return "This course has started";
  if (lower.includes("open") || lower.includes("avail")) return "Open";
  return raw;
}

function parseNonIsoDate(raw: string): string | null {
  if (!raw) return null;
  const months: Record<string, string> = {
    Jan: "01", Feb: "02", Mar: "03", Apr: "04",
    May: "05", Jun: "06", Jul: "07", Aug: "08",
    Sep: "09", Oct: "10", Nov: "11", Dec: "12",
  };
  const match = raw.trim().match(/^([A-Za-z]{3})-(\d{2})-(\d{4})$/);
  if (!match) return null;
  const [, mon, day, year] = match;
  const mm = months[mon];
  if (!mm) return null;
  return `${year}-${mm}-${day}`;
}

function parseFromTo(fromTo: string): { start_date: string | null; end_date: string | null } {
  if (!fromTo) return { start_date: null, end_date: null };
  const parts = fromTo.split(" to ");
  return {
    start_date: parseNonIsoDate(parts[0]),
    end_date: parseNonIsoDate(parts[1]),
  };
}

function parseDaysOfWeek(raw: string): string[] {
  if (!raw) return [];
  return raw.trim().split(/\s+/).filter(Boolean);
}

function parseTime(hour: number | string, min: number | string): string | null {
  const h = String(hour).padStart(2, "0");
  const m = String(min).padStart(2, "0");
  if (h === "00" && m === "00") return null;
  return `${h}:${m}:00`;
}

function inferActivityType(category: string, title: string): string {
  const val = `${category} ${title}`.toLowerCase();
  if (val.includes("ball hockey")) return "sports";
  if (val.includes("skat") || val.includes("hockey") || val.includes("shinny") || val.includes("ice rink") || val.includes("figure skating") || val.includes("speed skate") || val.includes("ringette") || val.includes("broomball")) return "skating";
  if (val.includes("swim") || val.includes("pool") || val.includes("aqua") || val.includes("diving") || val.includes("water polo")) return "aquatics";
  if (val.includes("fitness") || val.includes("yoga") || val.includes("cardio") || val.includes("pilates") || val.includes("zumba") || val.includes("tai chi") || val.includes("taichi") || val.includes("bootcamp") || val.includes("boot camp") || val.includes("weight training") || val.includes("stretching")) return "fitness";
  if (val.includes("art") || val.includes("paint") || val.includes("craft") || val.includes("music") || val.includes("dance") || val.includes("ballet") || val.includes("drama") || val.includes("theatre") || val.includes("theater") || val.includes("pottery") || val.includes("ceramics")) return "arts";
  if (val.includes("sport") || val.includes("basketball") || val.includes("tennis") || val.includes("soccer") || val.includes("baseball") || val.includes("pickleball") || val.includes("badminton") || val.includes("volleyball") || val.includes("squash") || val.includes("dodgeball") || val.includes("floor hockey") || val.includes("lacrosse") || val.includes("cricket") || val.includes("softball") || val.includes("table tennis") || val.includes("ping pong")) return "sports";
  return "other";
}

function inferSubActivity(activityType: string, activityTitle: string, courseTitle: string): string | null {
  const val = `${activityTitle} ${courseTitle}`.toLowerCase();

  if (activityType === "skating") {
    if (val.includes("hockey") || val.includes("shinny") || val.includes("stick")) return "Hockey";
    if (val.includes("figure") || val.includes("learn to skate")) return "Figure Skating";
    if (val.includes("speed skate") || val.includes("speed skating")) return "Speed Skating";
    if (val.includes("ringette")) return "Ringette";
    if (val.includes("broomball")) return "Broomball";
    return "Public Skating";
  }
  if (activityType === "aquatics") {
    if (val.includes("aquafit") || val.includes("aqua fit") || val.includes("water aerobic")) return "Aquafit";
    if (val.includes("lesson") || val.includes("learn to swim")) return "Swim Lessons";
    if (val.includes("lane") || val.includes("lap") || val.includes("length")) return "Lane Swimming";
    if (val.includes("dive") || val.includes("diving")) return "Diving";
    if (val.includes("tot") || val.includes("parent & tot")) return "Parent & Tot Swim";
    if (val.includes("water polo")) return "Water Polo";
    return "Leisure Swim";
  }
  if (activityType === "fitness") {
    if (val.includes("yoga")) return "Yoga";
    if (val.includes("pilates")) return "Pilates";
    if (val.includes("zumba")) return "Zumba";
    if (val.includes("cardio") || val.includes("bootcamp") || val.includes("boot camp") || val.includes("hiit")) return "Cardio";
    if (val.includes("tai chi") || val.includes("taichi")) return "Tai Chi";
    return null;
  }
  if (activityType === "arts") {
    if (val.includes("dance") || val.includes("ballet") || val.includes("hip hop") || val.includes("salsa") || val.includes("ballroom")) return "Dance";
    if (val.includes("paint") || val.includes("draw") || val.includes("sketch") || val.includes("watercolour") || val.includes("watercolor")) return "Painting";
    if (val.includes("potter") || val.includes("ceramics") || val.includes("clay")) return "Pottery";
    if (val.includes("craft") || val.includes("knit") || val.includes("sew")) return "Crafts";
    if (val.includes("music") || val.includes("guitar") || val.includes("piano") || val.includes("choir") || val.includes("sing")) return "Music";
    if (val.includes("drama") || val.includes("theatre") || val.includes("theater")) return "Drama";
    return null;
  }
  if (activityType === "sports") {
    if (val.includes("pickleball")) return "Pickleball";
    if (val.includes("soccer") || val.includes(" football")) return "Soccer";
    if (val.includes("basketball")) return "Basketball";
    if (val.includes("badminton")) return "Badminton";
    if (val.includes("volleyball")) return "Volleyball";
    if (val.includes("table tennis") || val.includes("ping pong")) return "Table Tennis";
    if (val.includes("tennis")) return "Tennis";
    if (val.includes("baseball") || val.includes("softball")) return "Baseball";
    if (val.includes("squash")) return "Squash";
    if (val.includes("floor hockey")) return "Floor Hockey";
    if (val.includes("dodgeball")) return "Dodgeball";
    if (val.includes("lacrosse")) return "Lacrosse";
    if (val.includes("cricket")) return "Cricket";
    if (val.includes("ringette")) return "Ringette";
    if (val.includes("broomball")) return "Broomball";
    return null;
  }
  return null;
}

/** Fetches all pages from a CKAN datastore resource, calling processBatch for each page. */
async function streamCkanResource(
  resourceId: string,
  processBatch: (records: any[]) => Promise<void>
): Promise<number> {
  let offset = 0;
  let total = 0;
  const limit = 1000;
  while (true) {
    const url = `${CKAN_BASE}/api/3/action/datastore_search?resource_id=${resourceId}&limit=${limit}&offset=${offset}`;
    const res = await fetch(url);
    const json = await res.json();
    const batch: any[] = json?.result?.records ?? [];
    if (batch.length === 0) break;
    await processBatch(batch);
    total += batch.length;
    if (batch.length < limit) break;
    offset += limit;
  }
  return total;
}

/** Fetches all pages into memory — only used for small datasets (rinks ≤ 70 rows). */
async function fetchCkanResource(resourceId: string): Promise<any[]> {
  const records: any[] = [];
  await streamCkanResource(resourceId, async (batch) => { records.push(...batch); });
  return records;
}

async function fetchCkanPackage(packageId: string): Promise<any> {
  const url = `${CKAN_BASE}/api/3/action/package_show?id=${packageId}`;
  const res = await fetch(url);
  const json = await res.json();
  return json?.result;
}

/** Splits array into chunks and upserts each chunk sequentially. */
async function batchUpsert(
  supabase: any,
  table: string,
  rows: any[],
  batchSize: number,
  onConflict?: string
): Promise<void> {
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const upsertOptions = onConflict
      ? { onConflict, ignoreDuplicates: false }
      : { ignoreDuplicates: false };
    const result = await supabase.from(table).upsert(batch, upsertOptions);
    if (!result) throw new Error(`batchUpsert ${table}: No response from Supabase`);
    const { error } = result;
    if (error) throw new Error(`batchUpsert ${table}: ${error.message}`);
  }
}

// ─── Main ────────────────────────────────────────────────────────────────────

Deno.serve(async (_req) => {
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables");

    const supabase = createClient(url, key);

    const { data: logEntry, error: logError } = await supabase
      .from("sync_log")
      .insert({ function_name: "ingest-ckan", status: "running" })
      .select()
      .single();
    if (logError) throw new Error(`Failed to create sync_log entry: ${logError?.message || JSON.stringify(logError)}`);
    if (!logEntry) throw new Error("No log entry returned from insert");
    const logId = logEntry?.id;

    const rowCounts: Record<string, number> = {};

    // ── 1. LOCATIONS (from programs dataset locations sub-table) ──────────────
    const locationsPkg = await fetchCkanPackage("registered-programs-and-drop-in-courses-offering");
    const locationsResourceId = locationsPkg?.resources?.find((r: any) =>
      r.datastore_active && r.name?.toLowerCase().includes("location")
    )?.id;

    if (locationsResourceId) {
      const rawLocations = await fetchCkanResource(locationsResourceId);
      const locations = rawLocations.map((r: any) => {
        // CKAN Locations resource stores address as split components, NOT a single "Address" field.
        // Build a normalized address string from the parts.
        const addrParts = [
          nullify(r["Street No"]),
          nullify(r["Street No Suffix"]),
          nullify(r["Street Name"]),
          nullify(r["Street Type"]),
          nullify(r["Street Direction"]),
        ].filter(Boolean);
        const builtAddress = addrParts.length > 0 ? addrParts.join(" ") : null;
        return {
          id: r["Location ID"] ?? r["locationid"] ?? r["_id"],
          name: r["Location Name"] ?? r["Parent Asset Name"] ?? r["name"] ?? "",
          address: builtAddress,
          postal_code: nullify(r["Postal Code"]),
          ward: r["Ward"] ? String(r["Ward"]) : null,
          community_council: r["Community Council Area"] ?? null,
          district: r["District"] ?? r["Community Council Area"] ?? null,
          ...(r["geometry"] ? { raw_geometry: JSON.parse(r["geometry"]) } : {}),
        };
      });
      await batchUpsert(supabase, "locations", locations, UPSERT_CHUNK, "id");
      rowCounts.locations = locations.length;
    }

    // ── 2. INDOOR RINKS ───────────────────────────────────────────────────────
    const indoorPkg = await fetchCkanPackage("indoor-ice-rinks");
    const indoorResourceId = indoorPkg?.resources?.find((r: any) =>
      r.datastore_active && r.format?.toLowerCase() === "xlsx"
    )?.id ?? indoorPkg?.resources?.find((r: any) => r.datastore_active)?.id;

    if (indoorResourceId) {
      const rawIndoor = await fetchCkanResource(indoorResourceId);  // 63 rows — safe in memory

      const rinkLocations = rawIndoor
        .filter((r: any) => r["locationid"] && r["Address"])
        .map((r: any) => {
          let rawGeo = null;
          try { rawGeo = r["geometry"] ? JSON.parse(r["geometry"]) : null; } catch {}
          return {
            id: Number(r["locationid"]),
            name: r["Parent Asset Name"] ?? "",
            address: r["Address"] ?? null,
            postal_code: r["Postal Code"] ?? null,
            ward: r["Ward"] ? String(r["Ward"]) : null,
            community_council: r["Community Council Area"] ?? null,
            district: r["District"] ?? r["Community Council Area"] ?? null,
            ...(rawGeo ? { raw_geometry: rawGeo } : {}),
          };
        });
      // Upsert rink locations — always update raw_geometry when we have it
      for (const loc of rinkLocations) {
        await supabase.from("locations")
          .upsert(loc, { onConflict: "id" });
      }

      const rinks = rawIndoor.map((r: any) => ({
        location_id: Number(r["locationid"]),
        asset_id: Number(r["Asset ID"]),
        asset_name: r["Asset Name"] ?? "",
        public_name: r["Public Name"] ?? null,
        rink_type: "indoor" as const,
        pad_length_ft: r["Pad Length"] ? Number(r["Pad Length"]) : null,
        pad_width_ft: r["Pad Width"] ? Number(r["Pad Width"]) : null,
        ice_pad_size: r["Ice Pad Size Category"] ?? null,
        permit_class: r["Permit Classification"] ?? null,
        operated_by: r["Operated By"] ?? null,
        has_boards: r["Boards (Ice Rink)"]?.toLowerCase() === "yes",
        activity_type: "skating",
        metadata: {},
      }));
      await batchUpsert(supabase, "rinks", rinks, UPSERT_CHUNK, "asset_id");
      rowCounts.indoor_rinks = rinks.length;
    }

    // ── 3. OUTDOOR RINKS ──────────────────────────────────────────────────────
    const outdoorPkg = await fetchCkanPackage("outdoor-artificial-ice-rinks");
    const outdoorResourceId = outdoorPkg?.resources?.find((r: any) =>
      r.datastore_active && r.format?.toLowerCase() === "xlsx"
    )?.id ?? outdoorPkg?.resources?.find((r: any) => r.datastore_active)?.id;

    if (outdoorResourceId) {
      const rawOutdoor = await fetchCkanResource(outdoorResourceId);  // 69 rows — safe in memory

      const outdoorLocations = rawOutdoor
        .filter((r: any) => r["locationid"] && r["Address"])
        .map((r: any) => {
          let rawGeo = null;
          try { rawGeo = r["geometry"] ? JSON.parse(r["geometry"]) : null; } catch {}
          return {
            id: Number(r["locationid"]),
            name: r["Parent Asset Name"] ?? "",
            address: r["Address"] ?? null,
            postal_code: r["Postal Code"] ?? null,
            ward: r["Ward"] ? String(r["Ward"]) : null,
            community_council: r["Community Council Area"] ?? null,
            district: r["District"] ?? r["Community Council Area"] ?? null,
            ...(rawGeo ? { raw_geometry: rawGeo } : {}),
          };
        });
      // Upsert rink locations — always update raw_geometry when we have it
      for (const loc of outdoorLocations) {
        await supabase.from("locations")
          .upsert(loc, { onConflict: "id" });
      }

      const rinks = rawOutdoor.map((r: any) => ({
        location_id: Number(r["locationid"]),
        asset_id: Number(r["Asset ID"]),
        asset_name: r["Asset Name"] ?? "",
        public_name: r["Public Name"] ?? null,
        rink_type: "outdoor" as const,
        pad_length_ft: r["Pad Length"] ? Number(r["Pad Length"]) : null,
        pad_width_ft: r["Pad Width"] ? Number(r["Pad Width"]) : null,
        ice_pad_size: r["Ice Pad Size Category"] ?? null,
        permit_class: r["Permit Classification"] ?? null,
        operated_by: r["Operated By"] ?? null,
        has_boards: r["Boards (Ice Rink)"]?.toLowerCase() === "yes",
        activity_type: "skating",
        metadata: {},
      }));
      await batchUpsert(supabase, "rinks", rinks, UPSERT_CHUNK, "asset_id");
      rowCounts.outdoor_rinks = rinks.length;
    }

    // ── 4. PROGRAMS (streamed page-by-page, upserted in 500-row chunks) ───────
    const programsPkg = await fetchCkanPackage("registered-programs-and-drop-in-courses-offering");
    const programsResourceId = programsPkg?.resources?.find((r: any) =>
      r.datastore_active && r.name?.toLowerCase().includes("registered")
    )?.id;

    // Date ranges from THIS run's CKAN feed, used for season detection (step 7).
    const feedRanges: { start: string; end: string }[] = [];

    if (programsResourceId) {
      let programCount = 0;
      await streamCkanResource(programsResourceId, async (batch) => {
        const programs = batch.map((r: any) => {
          const { start_date, end_date } = parseFromTo(nullify(r["From To"]) ?? "");
          const minAge = nullify(r["Min Age"]);
          const maxAge = nullify(r["Max Age"]);
          const at = inferActivityType(nullify(r["Program Category"]) ?? "", nullify(r["Activity Title"]) ?? "");
          const actTitle = nullify(r["Activity Title"]) ?? "";
          const crsTitle = nullify(r["Course Title"]) ?? "";
          return {
            course_id: Number(r["Course_ID"]),
            location_id: Number(r["Location ID"]),
            activity_type: at,
            activity_title: nullify(r["Activity Title"]),
            course_title: nullify(r["Course Title"]),
            section: nullify(r["Section"]),
            days_of_week: parseDaysOfWeek(nullify(r["Days of The Week"]) ?? ""),
            start_date,
            end_date,
            start_time: parseTime(r["Start Hour"] ?? 0, r["Start Min"] ?? 0),
            end_time: parseTime(r["End Hour"] ?? 0, r["End Min"] ?? 0),
            min_age_months: minAge ? Number(minAge) : null,
            max_age_months: maxAge ? Number(maxAge) : null,
            registration_date: nullify(r["Registration Date"]),
            status: normalizeStatus(nullify(r["Status / Information"])),
            activity_url: nullify(r["Activity URL"]),
            program_category: nullify(r["Program Category"]),
            sub_activity: inferSubActivity(at, actTitle, crsTitle),
            metadata: {},
          };
        });
        await batchUpsert(supabase, "programs", programs, UPSERT_CHUNK, "course_id");
        for (const p of programs) {
          if (p.start_date && p.end_date) feedRanges.push({ start: p.start_date, end: p.end_date });
        }
        programCount += programs.length;
      });
      rowCounts.programs = programCount;
    }

    // ── 5. DROP-INS (streamed page-by-page) ───────────────────────────────────
    const dropinResourceId = programsPkg?.resources?.find((r: any) =>
      r.datastore_active && r.name?.toLowerCase().includes("drop")
    )?.id;

    if (dropinResourceId) {
      let dropinCount = 0;
      await streamCkanResource(dropinResourceId, async (batch) => {
        const dropins = batch.map((r: any) => {
          const courseId = nullify(r["Course_ID"]);
          const ageMin = nullify(r["Age Min"]);
          const ageMax = nullify(r["Age Max"]);
          const crsTitle = nullify(r["Course Title"]) ?? "";
          const dropinAt = inferActivityType("", crsTitle);
          return {
            course_id: courseId ? Number(courseId) : null,
            location_id: Number(r["Location ID"]),
            activity_type: dropinAt,
            course_title: nullify(r["Course Title"]),
            section: nullify(r["Section"]),
            day_of_week: nullify(r["DayOftheWeek"]),
            first_date: nullify(r["First Date"]),
            last_date: nullify(r["Last Date"]),
            start_time: parseTime(r["Start Hour"] ?? 0, r["Start Minute"] ?? 0),
            end_time: parseTime(r["End Hour"] ?? 0, r["End Min"] ?? 0),
            min_age_months: ageMin ? Number(ageMin) * 12 : null,
            max_age_months: ageMax ? Number(ageMax) * 12 : null,
            sub_activity: inferSubActivity(dropinAt, "", crsTitle),
            metadata: {},
          };
        });
        // Deduplicate within this CKAN page by (course_id, location_id, first_date)
        // Some CKAN pages contain duplicate session rows; Postgres rejects intra-batch conflicts.
        const seen = new Set<string>();
        const dedupedDropins = dropins.filter((d) => {
          if (!d.course_id || !d.first_date) return true; // null course_id rows skip dedup
          const key = `${d.course_id}-${d.location_id}-${d.first_date}-${d.start_time}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        // Upsert on (course_id, location_id, first_date, start_time) — multiple time slots
        // can share the same course_id on the same date (e.g. Lane Swim at different hours).
        await batchUpsert(supabase, "dropins", dedupedDropins, UPSERT_CHUNK, "course_id,location_id,first_date,start_time");
        dropinCount += dedupedDropins.length;
      });
      rowCounts.dropins = dropinCount;
    }

    // ── 6. FACILITIES ─────────────────────────────────────────────────────────
    const FACILITIES_RESOURCE_ID = "e16505dc-f106-4b58-a689-ed0a2b8b0b69";
    const rawFacilities = await fetchCkanResource(FACILITIES_RESOURCE_ID);

    // Filter to known location_ids to avoid FK violations
    const { data: knownLocations } = await supabase.from("locations").select("id");
    const knownLocationIds = new Set((knownLocations ?? []).map((l: any) => l.id));

    const INDOOR_POOL_TYPES = new Set(["Indoor Pool"]);
    const OUTDOOR_POOL_TYPES = new Set(["Outdoor Pool", "Wading Pool", "Waterpark", "Splash Pad"]);
    const INDOOR_FACILITY_TYPES = new Set([
      "Weight/Cardio Room", "Gymnasium", "Craft Room", "Fitness/Dance Studio",
      "Auditorium", "Indoor Tennis Court", "Indoor Squash Court", "Indoor Track",
      "Indoor Bocce Court", "Indoor Dry Pad", "Curling Rink",
      "Computer/Training Room", "Snoezelen Room", "Recording Studio", "Games Room", "Playroom",
    ]);

    const facilities = rawFacilities
      .filter((r: any) => knownLocationIds.has(Number(r["Location ID"])))
      .map((r: any) => ({
        location_id: Number(r["Location ID"]),
        activity_type: inferActivityType(r["Facility Type (Display Name)"] ?? "", r["Section"] ?? ""),
        facility_name: r["Facility Type (Display Name)"] ?? null,
        section: r["Section"] ?? null,
        metadata: {
          course_id: r["Course_ID"] ?? null,
          raw: r,
        },
      }));

    // Facilities is a pure snapshot of CKAN, and no CKAN field is a stable unique key
    // (Facility ID is shared across facility types; _id is just a row number that can
    // shift on republish). So replace the snapshot instead of upserting: insert the new
    // rows first, then delete the older ones, so a failed run never leaves the table empty.
    if (facilities.length > 0) {
      const { data: maxRow, error: maxErr } = await supabase
        .from("facilities").select("id").order("id", { ascending: false }).limit(1);
      if (maxErr) throw new Error(`facilities max id: ${maxErr.message}`);
      const oldMaxId = maxRow?.[0]?.id ?? 0;

      for (let i = 0; i < facilities.length; i += UPSERT_CHUNK) {
        const chunk = facilities.slice(i, i + UPSERT_CHUNK);
        const result = await supabase.from("facilities").insert(chunk);
        if (!result) throw new Error(`facilities insert (offset ${i}): No response from Supabase`);
        const { error } = result;
        if (error) throw new Error(`facilities insert (offset ${i}): ${error.message}`);
      }

      const { error: delErr } = await supabase.from("facilities").delete().lte("id", oldMaxId);
      if (delErr) throw new Error(`facilities delete old snapshot: ${delErr.message}`);
    }

    // Update venue_type on locations from facility display names
    const venueTypeByLocation = new Map<number, string>();
    for (const r of rawFacilities) {
      const locId = Number(r["Location ID"]);
      const ftype: string = r["Facility Type (Display Name)"] ?? "";
      if (!locId || !ftype) continue;
      const current = venueTypeByLocation.get(locId);
      if (current === "indoor") continue; // already highest priority
      if (INDOOR_POOL_TYPES.has(ftype)) { venueTypeByLocation.set(locId, "indoor"); continue; }
      if (current === "outdoor") continue;
      if (OUTDOOR_POOL_TYPES.has(ftype)) { venueTypeByLocation.set(locId, "outdoor"); continue; }
      if (INDOOR_FACILITY_TYPES.has(ftype)) { venueTypeByLocation.set(locId, "indoor"); }
    }
    for (const [locId, vtype] of venueTypeByLocation) {
      if (knownLocationIds.has(locId)) {
        await supabase.from("locations").update({ venue_type: vtype } as any).eq("id", locId);
      }
    }
    rowCounts.facilities = facilities.length;
    rowCounts.facilities_skipped = rawFacilities.length - facilities.length;

    // ── 7. SEASON DETECTION ───────────────────────────────────────────────────
    // Detect from this run's feed, not the programs table: that table keeps every past
    // season (66k rows), so min(start_date) was stuck on Sep 2025 ("Fall 2025" forever),
    // and the unpaginated select was also silently capped at 1,000 rows.
    // Only programs that haven't ended yet count; the most common season among them wins.
    const todayIso = new Date().toISOString().split("T")[0];
    const activeRanges = feedRanges.filter((r) => r.end >= todayIso);
    const rangesForSeason = activeRanges.length > 0 ? activeRanges : feedRanges;

    const seasonOf = (iso: string) => {
      const d = new Date(iso);
      const m = d.getUTCMonth(); // 0-indexed
      let label = "Winter";
      if (m >= 2 && m <= 4) label = "Spring";
      else if (m >= 5 && m <= 7) label = "Summer";
      else if (m >= 8 && m <= 10) label = "Fall";
      // Dec belongs to the Winter season that starts that month, so year is as-is.
      return { label, name: `${label} ${d.getUTCFullYear()}` };
    };

    const groups = new Map<string, { label: string; start: string; end: string; n: number }>();
    for (const r of rangesForSeason) {
      const { label, name } = seasonOf(r.start);
      const g = groups.get(name);
      if (!g) groups.set(name, { label, start: r.start, end: r.end, n: 1 });
      else {
        g.n++;
        if (r.start < g.start) g.start = r.start;
        if (r.end > g.end) g.end = r.end;
      }
    }

    if (groups.size > 0) {
      const [seasonName, best] = [...groups.entries()].sort((x, y) => y[1].n - x[1].n)[0];
      const seasonLabel = best.label;
      const minStart = new Date(best.start);
      const maxEnd = new Date(best.end);

      const { data: existingSeason } = await supabase
        .from("seasons")
        .select("id, start_date, end_date")
        .eq("season_name", seasonName)
        .single();

      if (!existingSeason) {
        // New season detected — insert it
        const insertRes = await supabase.from("seasons").insert({
          season_name: seasonName,
          season_label: seasonLabel,
          start_date: minStart.toISOString().split("T")[0],
          end_date: maxEnd.toISOString().split("T")[0],
          is_current: true,
          notes: `Auto-detected from programs dataset on ${new Date().toISOString().split("T")[0]}`,
        });
        if (!insertRes) throw new Error("seasons insert: No response from Supabase");
        if (insertRes.error) throw new Error(`seasons insert: ${insertRes.error?.message || JSON.stringify(insertRes.error)}`);

        // Mark all other seasons as not current
        const updateRes = await supabase
          .from("seasons")
          .update({ is_current: false })
          .neq("season_name", seasonName);
        if (!updateRes) throw new Error("seasons update: No response from Supabase");
        if (updateRes.error) throw new Error(`seasons update: ${updateRes.error?.message || JSON.stringify(updateRes.error)}`);

        rowCounts.new_season_detected = 1;
        rowCounts.season_name = seasonName as any;
      } else {
        // Season exists — check if date range has shifted (seasonal change)
        const existingStart = existingSeason.start_date;
        const existingEnd = existingSeason.end_date;
        const newStart = minStart.toISOString().split("T")[0];
        const newEnd = maxEnd.toISOString().split("T")[0];

        if (existingStart !== newStart || existingEnd !== newEnd) {
          await supabase.from("seasons").update({
            start_date: newStart,
            end_date: newEnd,
            notes: `Date range updated on ${new Date().toISOString().split("T")[0]}`,
          }).eq("id", existingSeason.id);
          rowCounts.season_updated = 1;
        }

        rowCounts.season_name = seasonName as any;

        // Existing season may not be flagged current (is_current was only set on insert).
        await supabase.from("seasons").update({ is_current: true }).eq("id", existingSeason.id);
        await supabase.from("seasons").update({ is_current: false }).neq("id", existingSeason.id);
      }

      // Backfill season_id on programs
      const { data: currentSeason } = await supabase
        .from("seasons")
        .select("id")
        .eq("is_current", true)
        .single();

      if (currentSeason) {
        await supabase
          .from("programs")
          .update({ season_id: currentSeason.id })
          .is("season_id", null);
        await supabase
          .from("dropins")
          .update({ season_id: currentSeason.id })
          .is("season_id", null);
      }
    }

    // ── 8. COORDINATES BACKFILL ───────────────────────────────────────────────
    // For all locations with raw_geometry, extract and set PostGIS coordinates
    const { data: geoLocations } = await supabase
      .from("locations")
      .select("id, raw_geometry")
      .not("raw_geometry", "is", null);

    if (geoLocations && geoLocations.length > 0) {
      let coordsUpdated = 0;
      for (const loc of geoLocations) {
        const geo = loc.raw_geometry as any;
        if (geo?.type === "Point" && Array.isArray(geo?.coordinates) && geo.coordinates.length === 2) {
          const [lng, lat] = geo.coordinates;
          if (typeof lng === "number" && typeof lat === "number") {
            const result = await supabase.rpc("set_location_coordinates", {
              loc_id: loc.id,
              lat,
              lng,
            });
            if (!result) throw new Error(`set_location_coordinates RPC: No response from Supabase`);
            const { error } = result;
            if (!error) coordsUpdated++;
          }
        }
      }
      rowCounts.coordinates_updated = coordsUpdated;
    }

    // ── Update sync log — success ─────────────────────────────────────────────
    await supabase.from("sync_log").update({
      status: "success",
      finished_at: new Date().toISOString(),
      rows_upserted: rowCounts,
    }).eq("id", logId);

    return new Response(JSON.stringify({ ok: true, rowCounts }), {
      headers: { "Content-Type": "application/json" },
    });

  } catch (err: any) {
    const errorMsg = err?.message || JSON.stringify(err) || "Unknown error";
    try {
      const logUpdateRes = await supabase.from("sync_log").update({
        status: "failed",
        finished_at: new Date().toISOString(),
        error_message: errorMsg,
      }).eq("id", logId);
      if (logUpdateRes?.error) {
        console.error("Failed to log error:", logUpdateRes.error);
      }
    } catch (logErr) {
      console.error("Caught error logging error:", logErr);
    }

    return new Response(JSON.stringify({ ok: false, error: errorMsg }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
});
