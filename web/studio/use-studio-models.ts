import { useState } from "react";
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

export function useStudioModels() {
  const [mode, setMode] = useState("loading");
  const [catalog, setCatalog] = useState<Catalog>({ models: [] });
  const [settings, setSettings] = useState<{ nodeId?: string }>();
  function open(nodeId?: string) {
    setSettings({ nodeId });
  }
  function close() {
    setSettings(undefined);
  }
  function pickerFor(
    locked: boolean,
    choose: ModelPickerProps["choose"],
  ): ModelPickerProps {
    return { catalog, defaultMode: mode, locked, choose, add: open };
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
    mode,
    catalog,
    settings,
    open,
    close,
    pickerFor,
    update,
    setMode,
    setCatalog,
  };
}
