import { useState, useCallback, useRef, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router';
import type {
  ThemeStyles,
  ThemeComponent,
  ThemeAssets,
  ThemeSettings,
  ThemeVersion,
  ThemeComponent as DraggableComponent,
} from '../../types/theme';
import {
  DEFAULT_THEME_STYLES,
  DEFAULT_THEME_COMPONENTS,
  DEFAULT_THEME_ASSETS,
  DEFAULT_THEME_SETTINGS,
} from '../../types/theme';
import { rollbackTheme, updateTheme, publishTheme } from '../../api/themes';
import ComponentPalette from './ComponentPalette';
import ThemeCanvas from './ThemeCanvas';
import LivePreview from './LivePreview';
import StyleEditor from './StyleEditor';
import ImageUploader from './ImageUploader';
import ThemeTemplates from './ThemeTemplates';
import ThemeVersionHistory from './ThemeVersionHistory';
import { useCanWriteRealm } from '../../hooks/usePermissions';
import { useFormat, useT } from '../../i18n';
import { isAuthInterruption } from '../../api/client';
import { normalizeApiError } from '../../api/errors';
import ConfirmDialog from '../../components/ConfirmDialog';
import { Alert, Button, Ltr } from '../../components/ui';
import { useActionMutation } from '../../hooks/useActionMutation';
import { useNotify } from '../../hooks/useNotify';

// ─── Viewport type ─────────────────────────────────────────────────────────────

type ViewportSize = 'desktop' | 'tablet' | 'mobile';

// ─── Layout sections ──────────────────────────────────────────────────────────

type LayoutSection = 'canvas' | 'preview';

// ─── Editor panel type ────────────────────────────────────────────────────────

type EditorPanel =
  'palette' | 'canvas' | 'styles' | 'assets' | 'templates' | 'history';

// ─── Component ────────────────────────────────────────────────────────────────

export default function ThemeBuilderPage() {
  const { t, rich } = useT('theme-builder');
  const format = useFormat();
  const canWrite = useCanWriteRealm();
  const { name: realmName } = useParams<{ name: string }>();

  // ── Theme state (shared across all sections) ──────────────────────────────

  const [styles, setStyles] = useState<ThemeStyles>(DEFAULT_THEME_STYLES);
  const [components, setComponents] = useState<ThemeComponent[]>(
    DEFAULT_THEME_COMPONENTS,
  );
  const [assets, setAssets] = useState<ThemeAssets>(DEFAULT_THEME_ASSETS);
  const [settings, setSettings] = useState<ThemeSettings>(
    DEFAULT_THEME_SETTINGS,
  );

  // ── UI state ─────────────────────────────────────────────────────────────

  const [viewportSize, setViewportSize] = useState<ViewportSize>('desktop');
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(
    null,
  );
  const [activeSection, setActiveSection] = useState<LayoutSection>('canvas');
  const [editorPanel, setEditorPanel] = useState<EditorPanel>('canvas');
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileStatus, setFileStatus] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Placeholder theme state (would come from API in real implementation)
  const [themeId] = useState<string>('demo-theme-id');
  const [currentVersion, setCurrentVersion] = useState<number>(1);

  const notify = useNotify();
  const queryClient = useQueryClient();
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<ThemeVersion | null>(null);
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const autoSaveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const themeStateRef = useRef({ styles, components, assets, settings });
  useEffect(() => {
    themeStateRef.current = { styles, components, assets, settings };
  }, [styles, components, assets, settings]);

  function refreshHistory() {
    return queryClient.invalidateQueries({
      queryKey: ['theme-versions', realmName || '', themeId],
    });
  }

  const save = useActionMutation({
    feedback: 'local',
    mutationFn: async (reason: 'manual' | 'auto-save' | 'publish') => {
      const state = themeStateRef.current;
      await updateTheme(realmName || '', themeId, state);
      setLastSaved(new Date());
      if (themeStateRef.current === state) setHasUnsavedChanges(false);
      if (reason === 'publish') return publishTheme(realmName || '', themeId);
    },
    onSuccess: (result, reason) => {
      if (reason === 'publish') {
        if (result?.version) setCurrentVersion(result.version);
        notify('success', ['theme-builder', 'page.published']);
        return refreshHistory();
      }
      if (reason === 'manual')
        notify('success', ['theme-builder', 'page.saved']);
    },
  });

  const restore = useActionMutation({
    feedback: 'local',
    mutationFn: (version: number) =>
      rollbackTheme(realmName || '', themeId, version),
    onSuccess: (theme) => {
      if (theme.styles) setStyles(theme.styles);
      if (theme.components) setComponents(theme.components);
      if (theme.assets) setAssets((prev) => ({ ...prev, ...theme.assets }));
      if (theme.settings)
        setSettings((prev) => ({ ...prev, ...theme.settings }));
      if (theme.version) setCurrentVersion(theme.version);
      notify('success', ['theme-builder', 'page.restored']);
      return refreshHistory();
    },
  });

  const busy = save.isPending || restore.isPending;
  const { mutate } = save;
  const handleSaveRef = useRef(mutate);
  useEffect(() => {
    handleSaveRef.current = (reason) => {
      if (canWrite && !busy && !confirmPublish && !restoreTarget)
        mutate(reason);
    };
  }, [canWrite, busy, confirmPublish, restoreTarget, mutate]);

  // ── Auto-save effect ────────────────────────────────────────────────────────

  useEffect(() => {
    // Track changes by comparing with ref values
    const prev = themeStateRef.current;
    const hasChanges =
      prev.styles !== styles ||
      prev.components !== components ||
      prev.assets !== assets ||
      prev.settings !== settings;

    if (hasChanges) {
      setHasUnsavedChanges(true);

      // Clear existing timeout
      if (autoSaveTimeoutRef.current) {
        clearTimeout(autoSaveTimeoutRef.current);
      }

      // Set new auto-save timeout (5 seconds of inactivity)
      autoSaveTimeoutRef.current = setTimeout(() => {
        handleSaveRef.current('auto-save');
      }, 5000);
    }

    return () => {
      if (autoSaveTimeoutRef.current) {
        clearTimeout(autoSaveTimeoutRef.current);
      }
    };
  }, [styles, components, assets, settings]);

  // ── Handlers ─────────────────────────────────────────────────────────────

  const handleViewportChange = useCallback((size: ViewportSize) => {
    setViewportSize(size);
  }, []);

  const handleComponentsChange = useCallback((updated: ThemeComponent[]) => {
    setComponents(updated);
  }, []);

  const handleSelectComponent = useCallback(
    (component: DraggableComponent | null) => {
      setSelectedComponentId(component?.id ?? null);
    },
    [],
  );

  const handleStylesChange = useCallback((updated: ThemeStyles) => {
    setStyles(updated);
  }, []);

  const handleAssetsChange = useCallback((updated: ThemeAssets) => {
    setAssets(updated);
  }, []);

  const handleApplyTemplate = useCallback(
    (template: {
      styles: ThemeStyles;
      components: ThemeComponent[];
      assets: Partial<ThemeAssets>;
      settings: Partial<ThemeSettings>;
    }) => {
      setStyles(template.styles);
      setComponents(template.components);
      if (template.assets.logoUrl !== undefined) {
        setAssets((prev) => ({
          ...prev,
          logoUrl: template.assets.logoUrl ?? null,
        }));
      }
      if (template.assets.backgroundImageUrl !== undefined) {
        setAssets((prev) => ({
          ...prev,
          backgroundImageUrl: template.assets.backgroundImageUrl ?? null,
        }));
      }
      if (template.assets.faviconUrl !== undefined) {
        setAssets((prev) => ({
          ...prev,
          faviconUrl: template.assets.faviconUrl ?? null,
        }));
      }
      setSettings((prev) => ({ ...prev, ...template.settings }));
    },
    [],
  );

  // ── Import/Export handlers ──────────────────────────────────────────────

  interface ThemeExportData {
    version: string;
    realmName?: string;
    exportedAt?: string;
    styles: ThemeStyles;
    components: ThemeComponent[];
    assets: ThemeAssets;
    settings: ThemeSettings;
  }

  const validateImportData = useCallback(
    (data: unknown): data is ThemeExportData => {
      if (!data || typeof data !== 'object') return false;
      const obj = data as Record<string, unknown>;
      if (!obj.styles || typeof obj.styles !== 'object') return false;
      if (!Array.isArray(obj.components)) return false;
      if (!obj.assets || typeof obj.assets !== 'object') return false;
      if (!obj.settings || typeof obj.settings !== 'object') return false;
      return true;
    },
    [],
  );

  const handleImportTheme = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      setFileError(null);
      setFileStatus(null);
      setReading(true);
      const reader = new FileReader();
      reader.onloadend = () => setReading(false);
      reader.onload = (e) => {
        try {
          const text = e.target?.result as string;
          const parsed = JSON.parse(text);

          if (!validateImportData(parsed)) {
            setFileError(t('page.importInvalidTheme'));
            return;
          }

          setStyles(parsed.styles);
          setComponents(parsed.components);
          setAssets(parsed.assets);
          setSettings(parsed.settings);
          setFileStatus(t('page.imported'));
        } catch {
          setFileError(t('page.importInvalidJson'));
        }
      };
      reader.onerror = () => {
        setFileError(t('page.importReadFailed'));
      };
      reader.readAsText(file);

      // Reset the input so the same file can be selected again
      event.target.value = '';
    },
    [validateImportData, t],
  );

  function download() {
    setFileError(null);
    setFileStatus(null);
    let url: string | undefined;
    try {
      const exportData = {
        version: '1.0',
        realmName,
        exportedAt: new Date().toISOString(),
        styles,
        components,
        assets,
        settings,
      };
      const blob = new Blob([JSON.stringify(exportData, null, 2)], {
        type: 'application/json',
      });
      url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${realmName}-theme-export.json`;
      a.click();
      setFileStatus(t('page.downloadStarted'));
    } catch {
      setFileError(t('page.exportFailed'));
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-line bg-surface px-6 py-4">
        <div className="flex items-center gap-4">
          <h1 className="text-2xl font-bold text-fg">{t('page.title')}</h1>
          <span className="rounded bg-sunken px-2 py-1 text-sm text-muted">
            {rich('page.realm', { realm: <Ltr>{realmName}</Ltr> })}
          </span>
          {lastSaved && (
            <span className="text-xs text-subtle">
              {hasUnsavedChanges
                ? t('page.unsaved')
                : t('page.savedAt', { time: format.time(lastSaved) })}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleImportTheme}
            disabled={reading}
            className="hidden"
          />
          <Button
            size="sm"
            variant="secondary"
            loading={reading}
            onClick={() => fileInputRef.current?.click()}
          >
            {t('page.import')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={reading}
            onClick={download}
          >
            {t('page.export')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => save.mutate('manual')}
            disabled={!canWrite || busy || !hasUnsavedChanges}
            loading={save.isPending && save.variables !== 'publish'}
            loadingLabel={t('page.saving')}
          >
            {t('common:actions.save')}
          </Button>
          <Button
            size="sm"
            onClick={() => setConfirmPublish(true)}
            disabled={!canWrite || busy}
            loading={save.isPending && save.variables === 'publish'}
            loadingLabel={t('page.publishing')}
          >
            {t('page.publish')}
          </Button>
          <ConfirmDialog
            isOpen={confirmPublish}
            title={t('page.publish')}
            message={t('page.confirmPublish')}
            confirmText={t('page.publish')}
            confirmDisabled={!canWrite || restore.isPending}
            onConfirm={() => save.mutateAsync('publish')}
            onClose={() => setConfirmPublish(false)}
          />
          {restoreTarget && (
            <ConfirmDialog
              isOpen
              title={t('history.restore')}
              message={t('history.confirmRestore', {
                version: restoreTarget.version,
              })}
              confirmText={t('history.restore')}
              confirmDisabled={!canWrite || save.isPending}
              onConfirm={() => restore.mutateAsync(restoreTarget.version)}
              onClose={() => setRestoreTarget(null)}
            />
          )}
          {save.isError &&
            !confirmPublish &&
            !isAuthInterruption(save.error) && (
              <Alert
                title={t(
                  save.variables === 'publish'
                    ? 'page.publishFailed'
                    : 'page.saveFailed',
                )}
              >
                {normalizeApiError(save.error, {}).message}
              </Alert>
            )}
          <button
            onClick={() => setActiveSection('canvas')}
            className={`rounded px-3 py-1.5 text-sm font-medium transition-colors ${
              activeSection === 'canvas'
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-hover'
            }`}
          >
            {t('page.editor')}
          </button>
          <button
            onClick={() => setActiveSection('preview')}
            className={`rounded px-3 py-1.5 text-sm font-medium transition-colors ${
              activeSection === 'preview'
                ? 'bg-accent-soft text-accent'
                : 'text-muted hover:bg-hover'
            }`}
          >
            {t('page.previewOnly')}
          </button>
        </div>
      </div>

      {fileError && <Alert>{fileError}</Alert>}
      {fileStatus && (
        <p role="status" className="px-6 py-2 text-sm text-success-fg">
          {fileStatus}
        </p>
      )}

      {/* Main content area */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left: Component palette */}
        <div className="w-52 shrink-0 overflow-y-auto border-e border-line bg-sunken p-4">
          <ComponentPalette
            onAddComponent={(type) => {
              // When adding from palette, create a new component and add to state
              const id = `${type}-${Date.now()}`;
              const newComponent: ThemeComponent = {
                id,
                type,
                label: type.charAt(0).toUpperCase() + type.slice(1),
                order: components.length,
                visible: true,
                props: {},
              };
              setComponents((prev) => [...prev, newComponent]);
            }}
          />
        </div>

        {/* Middle: Canvas or Live Preview */}
        <div className="flex flex-1 flex-col overflow-hidden">
          {/* Section tabs */}
          <div className="flex border-b border-line bg-surface px-4">
            <button
              onClick={() => setActiveSection('canvas')}
              className={`border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
                activeSection === 'canvas'
                  ? 'border-accent text-accent'
                  : 'border-transparent text-subtle hover:text-fg'
              }`}
            >
              {t('page.canvas')}
            </button>
            <button
              onClick={() => setActiveSection('preview')}
              className={`border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
                activeSection === 'preview'
                  ? 'border-accent text-accent'
                  : 'border-transparent text-subtle hover:text-fg'
              }`}
            >
              {t('page.preview')}
            </button>
          </div>

          {/* Content */}
          <div className="flex flex-1 overflow-hidden">
            {activeSection === 'canvas' ? (
              <div className="flex flex-1">
                {/* Canvas area */}
                <div className="flex flex-1 flex-col">
                  <ThemeCanvas
                    components={components}
                    onChange={handleComponentsChange}
                    onSelectComponent={handleSelectComponent}
                    selectedComponentId={selectedComponentId}
                  />
                </div>
              </div>
            ) : (
              <LivePreview
                styles={styles}
                components={components}
                assets={assets}
                settings={settings}
                viewportSize={viewportSize}
                onViewportChange={handleViewportChange}
              />
            )}
          </div>
        </div>

        {/* Right: Live Preview or Style Editor (always visible when in canvas mode) */}
        {activeSection === 'canvas' && (
          <div className="w-[450px] shrink-0 flex flex-col border-s border-line">
            {/* Panel tabs */}
            <div className="flex border-b border-line bg-surface">
              <button
                onClick={() => setEditorPanel('canvas')}
                className={`flex-1 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                  editorPanel === 'canvas'
                    ? 'border-accent text-accent'
                    : 'border-transparent text-subtle hover:text-fg'
                }`}
              >
                {t('page.preview')}
              </button>
              <button
                onClick={() => setEditorPanel('styles')}
                className={`flex-1 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                  editorPanel === 'styles'
                    ? 'border-accent text-accent'
                    : 'border-transparent text-subtle hover:text-fg'
                }`}
              >
                {t('page.styles')}
              </button>
              <button
                onClick={() => setEditorPanel('assets')}
                className={`flex-1 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                  editorPanel === 'assets'
                    ? 'border-accent text-accent'
                    : 'border-transparent text-subtle hover:text-fg'
                }`}
              >
                {t('page.assets')}
              </button>
              <button
                onClick={() => setEditorPanel('templates')}
                className={`flex-1 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                  editorPanel === 'templates'
                    ? 'border-accent text-accent'
                    : 'border-transparent text-subtle hover:text-fg'
                }`}
              >
                {t('page.templates')}
              </button>
              <button
                onClick={() => setEditorPanel('history')}
                className={`flex-1 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${
                  editorPanel === 'history'
                    ? 'border-accent text-accent'
                    : 'border-transparent text-subtle hover:text-fg'
                }`}
              >
                {t('page.history')}
              </button>
            </div>
            {editorPanel === 'canvas' ? (
              <LivePreview
                styles={styles}
                components={components}
                assets={assets}
                settings={settings}
                viewportSize={viewportSize}
                onViewportChange={handleViewportChange}
              />
            ) : editorPanel === 'styles' ? (
              <StyleEditor
                styles={styles}
                assets={assets}
                onChange={handleStylesChange}
                onAssetsChange={handleAssetsChange}
              />
            ) : editorPanel === 'templates' ? (
              <ThemeTemplates
                onApplyTemplate={handleApplyTemplate}
                currentTemplateId={null}
              />
            ) : editorPanel === 'history' ? (
              <ThemeVersionHistory
                themeId={themeId}
                realmName={realmName || ''}
                currentVersion={currentVersion}
                busy={busy}
                restoring={restore.isPending ? restore.variables : undefined}
                onRollback={canWrite ? setRestoreTarget : undefined}
              />
            ) : (
              <div className="flex flex-col gap-6 p-4 overflow-y-auto">
                <ImageUploader
                  assets={assets}
                  onAssetsChange={handleAssetsChange}
                  uploadType="logo"
                  label={t('assets.logo')}
                  description={t('assets.logoHint')}
                  currentUrl={assets.logoUrl}
                />
                <ImageUploader
                  assets={assets}
                  onAssetsChange={handleAssetsChange}
                  uploadType="background"
                  label={t('assets.background')}
                  description={t('assets.backgroundHint')}
                  currentUrl={assets.backgroundImageUrl}
                />
                <ImageUploader
                  assets={assets}
                  onAssetsChange={handleAssetsChange}
                  uploadType="favicon"
                  label={t('assets.favicon')}
                  description={t('assets.faviconHint')}
                  currentUrl={assets.faviconUrl}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
