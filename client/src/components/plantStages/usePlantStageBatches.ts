import { useCallback, useEffect, useRef, useState } from "react";
import {
  deleteBatch,
  loadBatches,
  startBatch,
  updateBatch,
  type BatchChanges,
  type BatchesResponse,
  type NewBatch,
  type PlantStageBatch
} from "../../lib/plantStages";

type Filters = { season: number | "all"; status: "active" | "finished" | "all" };

/**
 * Batches for one season and status, shared by the desktop and mobile Plant
 * Stages screens: load, start, log or correct, and delete, each followed by
 * a fresh list so both screens always show what the server saved.
 */
export function usePlantStageBatches(initial: Filters) {
  const [filters, setFilters] = useState<Filters>(initial);
  const [data, setData] = useState<BatchesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const reload = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    try {
      const next = await loadBatches(filters);
      if (id === request.current) {
        setData(next);
        setError(null);
      }
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : "Couldn't load plant stages.");
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const start = useCallback(
    async (body: NewBatch): Promise<PlantStageBatch> => {
      const batch = await startBatch(body);
      await reload();
      return batch;
    },
    [reload]
  );

  const update = useCallback(
    async (id: string, changes: BatchChanges): Promise<PlantStageBatch> => {
      const batch = await updateBatch(id, changes);
      await reload();
      return batch;
    },
    [reload]
  );

  const remove = useCallback(
    async (id: string) => {
      await deleteBatch(id);
      await reload();
    },
    [reload]
  );

  return { filters, setFilters, data, loading, error, reload, start, update, remove };
}
