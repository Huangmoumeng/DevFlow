import { useCallback, useState } from "react";
import type { Catalog } from "../../shared/models";
import type { ModelPickerProps } from "../models";
import { modelRole, usesModel, type Flow } from "../../shared/flow";

export function modelUsage(displayed: Flow, mode: string) {
  const assigned = displayed.steps.filter((s) => usesModel(s, mode));
  const mixed =
    !!assigned.length &&
    displayed.steps.some((s) => modelRole(s) && !usesModel(s, mode));
  return { assigned, mixed };
}

export function useStudioModels(initial: Catalog) {
  const [catalog, setCatalog] = useState(initial);
  const [settings, setSettings] = useState<{ nodeId?: string }>();
  const open = useCallback((nodeId?: string) => {
    setSettings({ nodeId });
  }, []);
  function close() {
    setSettings(undefined);
  }
  function update(
    next: Catalog,
    choose: ModelPickerProps["choose"],
    id?: string,
  ) {
    setCatalog(next);
    if (id && settings?.nodeId) {
      choose(settings.nodeId, id);
      close();
    }
  }
  return {
    catalog,
    settings,
    open,
    close,
    update,
  };
}
