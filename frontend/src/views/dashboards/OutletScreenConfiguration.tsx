import { useEffect, useMemo, useState } from "react";
import { getAllOutlets } from "../../services/outlet/OutletService";
import { getAllMedia } from "../../services/media/MediaLibraryService";

import {
  createOutletScreen,
  deleteOutletScreen,
  getAllOutletScreens,
  updateOutletScreen,
} from "../../services/outlet/OutletScreenService";
import type { Outlet } from "../../types/Outlet";
import type { MediaLibraryItem } from "../../types/Media";
import type {
  Frequency,
  Orientation,
  OutletScreen,
  ScreenType,
  Tier,
} from "../../types/OutletScreen";
import "../../styling/OutletScreenConfigurationStyles.css";

function displayValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return "Null";
  }
  return String(value);
}

/*
 * The application timezone is fixed at Malaysia time (UTC+08:00).
 *
 * "Daily" only cares about time of day, so its date is pinned to a sentinel
 * so the column stays a normal TIMESTAMPTZ. Whatever reads this for playback
 * later must ignore the date portion for Daily screens.
 */
const OUTLET_TIMEZONE_OFFSET = "+08:00";
const DAILY_SENTINEL_DATE = "1970-01-01";
const MALAYSIA_OFFSET_MS = 8 * 60 * 60 * 1000;

/*
 * Parse a timestamp coming from the backend.
 *
 * The backend stores timestamps in UTC. If an ISO string arrives without a
 * timezone suffix (for example from a TIMESTAMP column) treat it as UTC,
 * never as the browser's local time.
 */
function parseStoredInstant(value: string): Date {
  const trimmed = value.trim();
  const hasTimezone = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed);
  return new Date(hasTimezone ? trimmed : `${trimmed}Z`);
}

function displayDate(value: string | null | undefined): string {
  if (!value) return "Null";
  const parsed = parseStoredInstant(value);
  if (Number.isNaN(parsed.getTime())) return "Null";
  return parsed.toLocaleString("en-MY", { timeZone: "Asia/Kuala_Lumpur" });
}

/*
  Converts a stored timestamp into Malaysia date ("YYYY-MM-DD") and
  time ("HH:MM") parts, independent of the browser's local timezone.
  This keeps edit-form round-trips consistent with the +08:00 offset
  that buildScheduleFields always sends back to the backend.
*/
export function splitDateTime(iso: string | null | undefined, isDaily = false): {
  date: string;
  time: string;
} {
  if (!iso) return { date: "", time: "" };
  const parsed = parseStoredInstant(iso);

  if (Number.isNaN(parsed.getTime())) {
    return {
      date: "",
      time: "",
    };
  }

  const malaysiaTime = new Date(parsed.getTime() + MALAYSIA_OFFSET_MS);
  const isoString = malaysiaTime.toISOString();

  const date = isoString.slice(0, 10);
  const time = isoString.slice(11, 16);

  if (isDaily) {
    return {
      date: DAILY_SENTINEL_DATE,
      time,
    };
  }

  return { date, time };
}

export function isLtoExpired(
  screen: Pick<OutletScreen, "frequency" | "end_datetime">,
  now: number,
): boolean {
  if (screen.frequency !== "LTO" || !screen.end_datetime) return false;

  const end = parseStoredInstant(screen.end_datetime);
  if (Number.isNaN(end.getTime())) return false;

  return now > end.getTime();
}

function displayScreenSchedule(screen: OutletScreen): string {
  if (screen.frequency === "Evergreen") return "All day";

  if (screen.frequency === "Daily") {
    const start = splitDateTime(screen.start_datetime, true).time;
    const end = splitDateTime(screen.end_datetime, true).time;

    if (!start && !end) return "Null";

    return `${start || "?"} – ${end || "?"}`;
  }
  // LTO (Limited Time Offer)
  if (!screen.start_datetime && !screen.end_datetime) return "Null";

  return `${displayDate(screen.start_datetime)} – ${displayDate(screen.end_datetime)}`;
}

const SCREEN_TYPES: ScreenType[] = ["Signage", "Media Player"];
const TIERS: Tier[] = ["Tier A", "Tier B"];
const ORIENTATIONS: Orientation[] = ["Portrait", "Landscape"];
const FREQUENCIES: Frequency[] = ["Evergreen", "Daily", "LTO"];

interface ScreenFormState {
  outlet_uid: string;
  screen_type: ScreenType | "";
  batch_num: string;
  tier: Tier | "";
  orientation: Orientation | "";
  video_uuid: string;
  frequency: Frequency;
  start_date: string;
  start_time: string;
  end_date: string;
  end_time: string;
}

const EMPTY_FORM: ScreenFormState = {
  outlet_uid: "",
  screen_type: "",
  batch_num: "",
  tier: "",
  orientation: "",
  video_uuid: "",
  frequency: "Evergreen",
  start_date: "",
  start_time: "",
  end_date: "",
  end_time: "",
};

export function validateScheduleFields(
  form: Pick<
    ScreenFormState,
    | "frequency"
    | "start_date"
    | "start_time"
    | "end_date"
    | "end_time"
  >,
): string | null {
  if (form.frequency !== "LTO") return null;

  if (
    !form.start_date ||
    !form.start_time ||
    !form.end_date ||
    !form.end_time
  ) {
    return "LTO requires a start date, start time, end date, and end time";
  }

  const start = new Date(
    `${form.start_date}T${form.start_time}:00${OUTLET_TIMEZONE_OFFSET}`,
  );
  const end = new Date(
    `${form.end_date}T${form.end_time}:00${OUTLET_TIMEZONE_OFFSET}`,
  );

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return "LTO start and end must be valid dates and times";
  }

  if (end.getTime() <= start.getTime()) {
    return "LTO end must be after start";
  }

  return null;
}

export default function OutletScreenConfiguration() {
  const [screens, setScreens] = useState<OutletScreen[]>([]);
  const [outlets, setOutlets] = useState<Outlet[]>([]);
  const [media, setMedia] = useState<MediaLibraryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [outletSearch, setOutletSearch] = useState("");

  const [showForm, setShowForm] = useState(false);
  const [editingScreenId, setEditingScreenId] = useState<string | null>(null);
  const [form, setForm] = useState<ScreenFormState>(EMPTY_FORM);
  const [outletFilter, setOutletFilter] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    loadData();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  async function loadData() {
    try {
      setLoading(true);
      setError(null);

      const [screenData, outletData, mediaData] = await Promise.all([
        getAllOutletScreens(),
        getAllOutlets(),
        getAllMedia(),
      ]);

      setScreens(screenData);
      setOutlets(outletData);
      setMedia(mediaData);
    } catch (error) {
      console.error("Failed to fetch outlet screens:", error);
      setError("Failed to load outlet screen information");
    } finally {
      setLoading(false);
    }
  }

  const filteredScreens = useMemo(() => {
    const query = outletSearch.trim().toLowerCase();
    if (!query) return screens;
    return screens.filter(
      (screen) =>
        (screen.outlet_name ?? "").toLowerCase().includes(query) ||
        String(screen.outlet_uid ?? "").toLowerCase().includes(query),
    );
  }, [screens, outletSearch]);

  const filteredOutlets = useMemo(() => {
    const query = outletFilter.trim().toLowerCase();
    if (!query) return outlets;
    return outlets.filter(
      (outlet) =>
        (outlet.outlet_name ?? "").toLowerCase().includes(query) ||
        String(outlet.outlet_id ?? "").toLowerCase().includes(query),
    );
  }, [outlets, outletFilter]);

  const outletOptions = useMemo(() => {
    if (
      !form.outlet_uid ||
      filteredOutlets.some((outlet) => outlet.uuid === form.outlet_uid)
    ) {
      return filteredOutlets;
    }
    const selected = outlets.find((outlet) => outlet.uuid === form.outlet_uid);
    return selected ? [selected, ...filteredOutlets] : filteredOutlets;
  }, [filteredOutlets, outlets, form.outlet_uid]);

  // Opens the form to add a new outlet screen
  function openAddForm() {
    setEditingScreenId(null);
    setForm(EMPTY_FORM);
    setOutletFilter("");
    setFormError(null);
    setShowForm(true);
  }

  // Opens the editing form of an existing outlet screen
  function openEditForm(screen: OutletScreen) {
    const start = splitDateTime(
      screen.start_datetime,
      screen.frequency === "Daily");

    const end = splitDateTime(
      screen.end_datetime,
      screen.frequency === "Daily");

    setEditingScreenId(screen.screen_id);
    
    setForm({
      outlet_uid: screen.outlet_uid,
      screen_type: screen.screen_type,
      batch_num: screen.batch_num?.toString() ?? "",
      tier: screen.tier ?? "",
      orientation: screen.orientation,
      video_uuid: screen.video_uuid ?? "",
      frequency: screen.frequency,
      start_date: start.date,
      start_time: start.time,
      end_date: end.date,
      end_time: end.time,
    });

    setOutletFilter("");
    setFormError(null);
    setShowForm(true);
  }

  // Closes forms
  function closeForm() {
    setShowForm(false);
    setEditingScreenId(null);
    setForm(EMPTY_FORM);
    setOutletFilter("");
    setFormError(null);
  }

  /*
   * outlet_name is never typed in — it's looked up from the outlet the admin
   * Picked in the dropdown, using data already fetched for the dropdown itself.
   */
  const selectedOutletName = outlets.find(
    (o) => o.uuid === form.outlet_uid,
  )?.outlet_name;

  function buildScheduleFields(): {
    start_datetime: string | null;
    end_datetime: string | null;
  } {
    // Evergreen = no schedule boundaries.
    if (form.frequency === "Evergreen") {
      return { start_datetime: null, end_datetime: null };
    }

    // ===========================================================================
    // Daily
    // ===========================================================================
    //
    // Daily schedules are stored in the TIMESTAMPTZ column using a sentinel date.
    //
    // IMPORTANT:
    // We explicitly attach Malaysia's +08:00 offset.
    //
    // Example:
    //
    // Admin selects:
    //   10:53
    //
    // We send:
    //   1970-01-01T10:53:00+08:00
    //
    // PostgreSQL converts that to:
    //   1970-01-01T02:53:00+00:00
    //
    // Which means the stored timestamp represents 10:53 AM Malaysia time.
    //
    // ===========================================================================
    if (form.frequency === "Daily") {
      return {
        start_datetime: form.start_time
          ? `${DAILY_SENTINEL_DATE}T${form.start_time}:00${OUTLET_TIMEZONE_OFFSET}`
          : null,

        end_datetime: form.end_time
          ? `${DAILY_SENTINEL_DATE}T${form.end_time}:00${OUTLET_TIMEZONE_OFFSET}`
          : null,
      };
    }

    // ===========================================================================
    // LTO
    // ===========================================================================
    //
    // LTO is a real calendar date + time.
    //
    // Example:
    //
    //   2026-08-21 + 15:15
    //
    // becomes:
    //
    //   2026-08-21T15:15:00+08:00
    //
    // PostgreSQL then stores the equivalent UTC timestamp.
    //
    // ===========================================================================
    return {
      start_datetime:
        form.start_date && form.start_time
          ? `${form.start_date}T${form.start_time}:00${OUTLET_TIMEZONE_OFFSET}`
          : null,

      end_datetime:
        form.end_date && form.end_time
          ? `${form.end_date}T${form.end_time}:00${OUTLET_TIMEZONE_OFFSET}`
          : null,
    };
  }

  async function handleSubmit(event: React.SubmitEvent) {
    event.preventDefault();
    setFormError(null);

    if (!form.outlet_uid || !form.screen_type || !form.orientation) {
      setFormError("Outlet, screen type, and orientation are required");
      return;
    }

    const scheduleError = validateScheduleFields(form);
    if (scheduleError) {
      setFormError(scheduleError);
      return;
    }

    const { start_datetime, end_datetime } = buildScheduleFields();

    const payload = {
      outlet_uid: form.outlet_uid,
      screen_type: form.screen_type as ScreenType,
      orientation: form.orientation as Orientation,
      batch_num:
        form.screen_type === "Media Player" && form.batch_num
          ? Number(form.batch_num)
          : null,
      tier: form.tier || null,
      video_uuid: form.video_uuid || null,
      frequency: form.frequency,
      start_datetime,
      end_datetime,
    };

    try {
      setSubmitting(true);

      if (editingScreenId) {
        await updateOutletScreen(editingScreenId, payload);
      } else {
        await createOutletScreen(payload);
      }

      closeForm();
      await loadData();
    } catch (error) {
      console.error("Failed to save outlet screen:", error);
      setFormError(
        error instanceof Error ? error.message : "Failed to save screen",
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(screen: OutletScreen) {
    const confirmed = window.confirm(
      `Delete this screen config for ${screen.outlet_name ?? "this outlet"}? This cannot be undone.`,
    );

    if (!confirmed) return;

    try {
      await deleteOutletScreen(screen.screen_id);
      await loadData();
    } catch (error) {
      console.error("Failed to delete outlet screen:", error);
      setError(
        error instanceof Error ? error.message : "Failed to delete screen",
      );
    }
  }

  if (loading) {
    return (
      <div className="outlet-screen-dashboard">
        <div className="outlet-screen-dashboard-loading">
          Loading outlet screens...
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="outlet-screen-dashboard">
        <div className="outlet-screen-dashboard-error">
          <div>{error}</div>
          <button onClick={loadData}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div className="outlet-screen-dashboard">
      <div className="outlet-screen-dashboard-header">
        <h2>Outlet Screens</h2>
        <div>
          <input
            type="text"
            className="outlet-screen-search"
            placeholder="Search outlet..."
            aria-label="Search by outlet name"
            value={outletSearch}
            onChange={(e) => setOutletSearch(e.target.value)}
          />
          {outletSearch && (
            <button
              type="button"
              onClick={() => setOutletSearch("")}
              aria-label="Clear outlet search"
            >
              Clear
            </button>
          )}
          <button onClick={loadData}>Refresh</button>
          <button onClick={openAddForm}>Add Screen</button>
        </div>
      </div>

      {outletSearch && screens.length > 0 && (
        <p className="outlet-screen-filter-info">
          Showing {filteredScreens.length} of {screens.length} screens
        </p>
      )}

      {screens.length === 0 ? (
        <div className="empty-state">
          <p>No outlet screens configured.</p>
        </div>
      ) : filteredScreens.length === 0 ? (
        <div className="empty-state">
          <p>No outlet screens match "{outletSearch}".</p>
        </div>
      ) : (
        <div className="outlet-screen-table-container">
          <table className="outlet-screen-table">
            <thead>
              <tr>
                <th></th>
                <th>Outlet</th>
                <th>Screen Type</th>
                <th>Batch</th>
                <th>Tier</th>
                <th>Orientation</th>
                <th>Video</th>
                <th>Frequency</th>
                <th>Schedule</th>
                <th>Created</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {filteredScreens.map((screen) => (
                <tr
                  key={screen.screen_id}
                  className={
                    isLtoExpired(screen, now)
                      ? "outlet-screen-row-expired"
                      : undefined
                  }
                >
                  <td className="outlet-screen-actions">
                    <button
                      className="outlet-screen-edit-btn"
                      onClick={() => openEditForm(screen)}
                    >
                      Edit
                    </button>
                    <button
                      className="outlet-screen-delete-btn"
                      onClick={() => handleDelete(screen)}
                    >
                      Delete
                    </button>
                  </td>
                  <td>{displayValue(screen.outlet_name)}</td>
                  <td>{displayValue(screen.screen_type)}</td>
                  <td>{displayValue(screen.batch_num)}</td>
                  <td>{displayValue(screen.tier)}</td>
                  <td>{displayValue(screen.orientation)}</td>
                  <td>{displayValue(screen.video_name)}</td>
                  <td>{displayValue(screen.frequency)}</td>
                  <td>{displayScreenSchedule(screen)}</td>
                  <td>{displayDate(screen.created_at)}</td>
                  <td>{displayDate(screen.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showForm && (
        <div className="outlet-screen-modal-backdrop">
          <div className="outlet-screen-modal">
            <h3>{editingScreenId ? "Edit Screen" : "Add Screen"}</h3>

            <form onSubmit={handleSubmit}>
              <label>
                Outlet
                <input
                  type="text"
                  className="outlet-screen-outlet-filter"
                  placeholder="Filter outlets by name or ID..."
                  aria-label="Filter outlets"
                  value={outletFilter}
                  onChange={(e) => setOutletFilter(e.target.value)}
                />
                <select
                  value={form.outlet_uid}
                  onChange={(e) =>
                    setForm({ ...form, outlet_uid: e.target.value })
                  }
                  required
                >
                  <option value="">Select an outlet</option>
                  {outletOptions.map((outlet) => (
                    <option key={outlet.uuid} value={outlet.uuid ?? ""}>
                      {outlet.outlet_name ?? outlet.outlet_id}
                    </option>
                  ))}
                </select>
                {outletFilter && outletOptions.length === 0 && (
                  <span className="outlet-screen-outlet-empty">
                    No outlets match "{outletFilter}".
                  </span>
                )}
              </label>

              {form.outlet_uid && (
                <p className="outlet-screen-name-preview">
                  Outlet name: {selectedOutletName ?? "Unknown"}
                </p>
              )}

              <label>
                Screen Type
                <select
                  value={form.screen_type}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      screen_type: e.target.value as ScreenType,
                      batch_num: "",
                    })
                  }
                  required
                >
                  <option value="">Select a screen type</option>
                  {SCREEN_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </label>

              {form.screen_type === "Media Player" && (
                <label>
                  Batch Number
                  <select
                    value={form.batch_num}
                    onChange={(e) =>
                      setForm({ ...form, batch_num: e.target.value })
                    }
                  >
                    <option value="">Select a batch</option>
                    <option value="1">1</option>
                    <option value="2">2</option>
                    <option value="3">3</option>
                  </select>
                </label>
              )}

              <label>
                Tier
                <select
                  value={form.tier}
                  onChange={(e) =>
                    setForm({ ...form, tier: e.target.value as Tier })
                  }
                >
                  <option value="">None</option>
                  {TIERS.map((tier) => (
                    <option key={tier} value={tier}>
                      {tier}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Orientation
                <select
                  value={form.orientation}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      orientation: e.target.value as Orientation,
                    })
                  }
                  required
                >
                  <option value="">Select orientation</option>
                  {ORIENTATIONS.map((orientation) => (
                    <option key={orientation} value={orientation}>
                      {orientation}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Video
                <select
                  value={form.video_uuid}
                  onChange={(e) =>
                    setForm({ ...form, video_uuid: e.target.value })
                  }
                >
                  <option value="">None</option>
                  {media.map((item) => (
                    <option key={item.media_id} value={item.media_id}>
                      {item.file_name}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                Frequency
                <select
                  value={form.frequency}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      frequency: e.target.value as Frequency,
                      start_date: "",
                      start_time: "",
                      end_date: "",
                      end_time: "",
                    })
                  }
                  required
                >
                  {FREQUENCIES.map((freq) => (
                    <option key={freq} value={freq}>
                      {freq}
                    </option>
                  ))}
                </select>
              </label>

              {form.frequency === "Daily" && (
                <>
                  <label>
                    Start Time
                    <input
                      type="time"
                      value={form.start_time}
                      onChange={(e) =>
                        setForm({ ...form, start_time: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    End Time
                    <input
                      type="time"
                      value={form.end_time}
                      onChange={(e) =>
                        setForm({ ...form, end_time: e.target.value })
                      }
                    />
                  </label>
                </>
              )}

              {form.frequency === "LTO" && (
                <>
                  <label>
                    Start Date
                    <input
                      type="date"
                      value={form.start_date}
                      onChange={(e) =>
                        setForm({ ...form, start_date: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Start Time
                    <input
                      type="time"
                      value={form.start_time}
                      onChange={(e) =>
                        setForm({ ...form, start_time: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    End Date
                    <input
                      type="date"
                      value={form.end_date}
                      onChange={(e) =>
                        setForm({ ...form, end_date: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    End Time
                    <input
                      type="time"
                      value={form.end_time}
                      onChange={(e) =>
                        setForm({ ...form, end_time: e.target.value })
                      }
                    />
                  </label>
                </>
              )}

              {formError && (
                <p className="outlet-screen-form-error">{formError}</p>
              )}

              <div className="outlet-screen-form-actions">
                <button type="button" onClick={closeForm} disabled={submitting}>
                  Cancel
                </button>
                <button type="submit" disabled={submitting}>
                  {submitting ? "Saving..." : "Save"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
