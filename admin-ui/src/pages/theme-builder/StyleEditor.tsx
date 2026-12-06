import { useState, type ChangeEvent } from 'react';
import type { ThemeStyles, ThemeColors, ThemeAssets } from '../../types/theme';
import ImageUploader from './ImageUploader';
import { useT } from '../../i18n';

interface StyleEditorProps {
  styles: ThemeStyles;
  assets: ThemeAssets;
  onChange: (styles: ThemeStyles) => void;
  onAssetsChange: (assets: ThemeAssets) => void;
}

// Color picker field component
function ColorField({
  label,
  value,
  onChange,
  description,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  description?: string;
}) {
  return (
    <div className="flex items-center justify-between py-2">
      <div className="flex flex-col">
        <label className="text-sm font-medium text-muted">{label}</label>
        {description && (
          <span className="text-xs text-subtle">{description}</span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={value}
          onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
          className="h-8 w-12 cursor-pointer rounded border border-line-strong p-0.5"
        />
        <input
          type="text"
          dir="ltr"
          value={value}
          onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
          className="w-24 rounded-md border border-line-strong px-2 py-1 text-sm uppercase shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
        />
      </div>
    </div>
  );
}

// Section header component
function SectionHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="border-b border-line py-3">
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      {subtitle && <p className="text-xs text-subtle">{subtitle}</p>}
    </div>
  );
}

export default function StyleEditor({
  styles,
  assets,
  onChange,
  onAssetsChange,
}: StyleEditorProps) {
  const { t } = useT('theme-builder');
  const [activeTab, setActiveTab] = useState<'colors' | 'typography' | 'spacing' | 'borders' | 'shadows' | 'logo'>('colors');

  const handleColorChange = (key: keyof ThemeColors, value: string) => {
    onChange({
      ...styles,
      colors: {
        ...styles.colors,
        [key]: value,
      },
    });
  };

  const handleTypographyChange = (key: string, value: string | number) => {
    onChange({
      ...styles,
      typography: {
        ...styles.typography,
        [key]: value,
      },
    });
  };

  const handleSpacingChange = (key: string, value: string) => {
    onChange({
      ...styles,
      spacing: {
        ...styles.spacing,
        [key]: value,
      },
    });
  };

  const handleBorderChange = (key: string, value: string) => {
    onChange({
      ...styles,
      borders: {
        ...styles.borders,
        [key]: value,
      },
    });
  };

  const handleShadowChange = (key: string, value: string) => {
    onChange({
      ...styles,
      shadows: {
        ...styles.shadows,
        [key]: value,
      },
    });
  };

  const tabs = [
    { key: 'colors' as const, label: t('style.colors') },
    { key: 'typography' as const, label: t('style.typography') },
    { key: 'spacing' as const, label: t('style.spacing') },
    { key: 'borders' as const, label: t('style.borders') },
    { key: 'shadows' as const, label: t('style.shadows') },
    { key: 'logo' as const, label: t('style.logo') },
  ];

  return (
    <div className="flex h-full flex-col bg-surface">
      {/* Tabs */}
      <div className="flex border-b border-line">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
              activeTab === tab.key
                ? 'border-accent text-accent'
                : 'border-transparent text-subtle hover:text-fg'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {/* Colors Tab */}
        {activeTab === 'colors' && (
          <div className="space-y-1">
            <SectionHeader
              title={t('style.primaryColors')}
              subtitle={t('style.mainBrandColorsForButtonsAndLinks')}
            />
            <ColorField
              label={t('style.primary')}
              value={styles.colors.primaryColor}
              onChange={(v) => handleColorChange('primaryColor', v)}
              description={t('style.mainBrandColor')}
            />
            <ColorField
              label={t('style.primaryHover')}
              value={styles.colors.primaryHoverColor}
              onChange={(v) => handleColorChange('primaryHoverColor', v)}
              description={t('style.colorOnButtonHover')}
            />
            <ColorField
              label={t('style.primaryActive')}
              value={styles.colors.primaryActiveColor}
              onChange={(v) => handleColorChange('primaryActiveColor', v)}
              description={t('style.colorWhenButtonIsPressed')}
            />
            <ColorField
              label={t('style.secondary')}
              value={styles.colors.secondaryColor}
              onChange={(v) => handleColorChange('secondaryColor', v)}
              description={t('style.secondaryActionsAndAccents')}
            />

            <div className="pt-4">
              <SectionHeader
                title={t('style.backgroundColors')}
                subtitle={t('style.colorsForBackgroundsAndCards')}
              />
              <ColorField
                label={t('style.background')}
                value={styles.colors.backgroundColor}
                onChange={(v) => handleColorChange('backgroundColor', v)}
                description={t('style.pageBackground')}
              />
              <ColorField
                label={t('style.card')}
                value={styles.colors.cardColor}
                onChange={(v) => handleColorChange('cardColor', v)}
                description={t('style.cardAndFormBackground')}
              />
              <ColorField
                label={t('style.surface')}
                value={styles.colors.surfaceColor}
                onChange={(v) => handleColorChange('surfaceColor', v)}
                description={t('style.elevatedSurfaces')}
              />
            </div>

            <div className="pt-4">
              <SectionHeader
                title={t('style.textColors')}
                subtitle={t('style.colorsForTextContent')}
              />
              <ColorField
                label={t('style.primaryText')}
                value={styles.colors.textColor}
                onChange={(v) => handleColorChange('textColor', v)}
                description={t('style.mainTextColor')}
              />
              <ColorField
                label={t('style.secondaryText')}
                value={styles.colors.textSecondaryColor}
                onChange={(v) => handleColorChange('textSecondaryColor', v)}
                description={t('style.mutedAndHelperText')}
              />
              <ColorField
                label={t('style.border')}
                value={styles.colors.borderColor}
                onChange={(v) => handleColorChange('borderColor', v)}
                description={t('style.borderAndDividerColor')}
              />
            </div>

            <div className="pt-4">
              <SectionHeader
                title={t('style.statusColors')}
                subtitle={t('style.colorsForAlertsAndStatusIndicators')}
              />
              <ColorField
                label={t('style.error')}
                value={styles.colors.errorColor}
                onChange={(v) => handleColorChange('errorColor', v)}
                description={t('style.errorMessagesAndAlerts')}
              />
              <ColorField
                label={t('style.warning')}
                value={styles.colors.warningColor}
                onChange={(v) => handleColorChange('warningColor', v)}
                description={t('style.warningMessages')}
              />
              <ColorField
                label={t('style.success')}
                value={styles.colors.successColor}
                onChange={(v) => handleColorChange('successColor', v)}
                description={t('style.successMessages')}
              />
              <ColorField
                label={t('style.info')}
                value={styles.colors.infoColor}
                onChange={(v) => handleColorChange('infoColor', v)}
                description={t('style.informationMessages')}
              />
            </div>
          </div>
        )}

        {/* Typography Tab */}
        {activeTab === 'typography' && (
          <div className="space-y-4">
            <SectionHeader
              title={t('style.fontFamily')}
              subtitle={t('style.primaryAndFallbackFonts')}
            />
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('style.primaryFont')}
              </label>
              <select
                value={styles.typography.fontFamily}
                onChange={(e) => handleTypographyChange('fontFamily', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="Inter, system-ui, -apple-system, sans-serif" translate="no">Inter</option>
                <option value="Roboto, system-ui, -apple-system, sans-serif" translate="no">Roboto</option>
                <option value="Open Sans, system-ui, -apple-system, sans-serif" translate="no">Open Sans</option>
                <option value="Poppins, system-ui, -apple-system, sans-serif" translate="no">Poppins</option>
                <option value="Montserrat, system-ui, -apple-system, sans-serif" translate="no">Montserrat</option>
                <option value="Lato, system-ui, -apple-system, sans-serif" translate="no">Lato</option>
                <option value="system-ui, -apple-system, BlinkMacSystemFont, sans-serif">{t('style.systemDefault')}</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('style.fontSizeBase')}
              </label>
              <select
                value={styles.typography.fontSizeBase}
                onChange={(e) => handleTypographyChange('fontSizeBase', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="14px" translate="no">14px</option>
                <option value="15px" translate="no">15px</option>
                <option value="16px" translate="no">16px</option>
                <option value="17px" translate="no">17px</option>
                <option value="18px" translate="no">18px</option>
              </select>
            </div>

            <SectionHeader title={t('style.fontSizes')} subtitle={t('style.textSizeScale')} />
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="mb-1.5 block text-xs text-subtle">{t('style.small')}</label>
                <select
                  value={styles.typography.fontSizeSmall}
                  onChange={(e) => handleTypographyChange('fontSizeSmall', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-2 py-1.5 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="12px" translate="no">12px</option>
                  <option value="13px" translate="no">13px</option>
                  <option value="14px" translate="no">14px</option>
                  <option value="15px" translate="no">15px</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-subtle">{t('style.base')}</label>
                <select
                  value={styles.typography.fontSizeBase}
                  onChange={(e) => handleTypographyChange('fontSizeBase', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-2 py-1.5 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="14px" translate="no">14px</option>
                  <option value="15px" translate="no">15px</option>
                  <option value="16px" translate="no">16px</option>
                  <option value="17px" translate="no">17px</option>
                  <option value="18px" translate="no">18px</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-subtle">{t('style.large')}</label>
                <select
                  value={styles.typography.fontSizeLarge}
                  onChange={(e) => handleTypographyChange('fontSizeLarge', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-2 py-1.5 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="16px" translate="no">16px</option>
                  <option value="17px" translate="no">17px</option>
                  <option value="18px" translate="no">18px</option>
                  <option value="20px" translate="no">20px</option>
                  <option value="22px" translate="no">22px</option>
                </select>
              </div>
            </div>

            <SectionHeader title={t('style.fontWeights')} subtitle={t('style.textWeightOptions')} />
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="mb-1.5 block text-xs text-subtle">{t('style.normal')}</label>
                <select
                  value={styles.typography.fontWeightNormal}
                  onChange={(e) => handleTypographyChange('fontWeightNormal', Number(e.target.value))}
                  className="w-full rounded-md border border-line-strong px-2 py-1.5 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="300">{t('style.weightLight', { weight: 300 })}</option>
                  <option value="400">{t('style.weightRegular', { weight: 400 })}</option>
                  <option value="500">{t('style.weightMedium', { weight: 500 })}</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-subtle">{t('style.medium')}</label>
                <select
                  value={styles.typography.fontWeightMedium}
                  onChange={(e) => handleTypographyChange('fontWeightMedium', Number(e.target.value))}
                  className="w-full rounded-md border border-line-strong px-2 py-1.5 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="400">{t('style.weightRegular', { weight: 400 })}</option>
                  <option value="500">{t('style.weightMedium', { weight: 500 })}</option>
                  <option value="600">{t('style.weightSemiBold', { weight: 600 })}</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs text-subtle">{t('style.bold')}</label>
                <select
                  value={styles.typography.fontWeightBold}
                  onChange={(e) => handleTypographyChange('fontWeightBold', Number(e.target.value))}
                  className="w-full rounded-md border border-line-strong px-2 py-1.5 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="600">{t('style.weightSemiBold', { weight: 600 })}</option>
                  <option value="700">{t('style.weightBold', { weight: 700 })}</option>
                  <option value="800">{t('style.weightExtraBold', { weight: 800 })}</option>
                </select>
              </div>
            </div>

            <SectionHeader title={t('style.lineHeightAndSpacing')} />
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('style.lineHeight')}
              </label>
              <select
                value={styles.typography.lineHeight}
                onChange={(e) => handleTypographyChange('lineHeight', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="1.25">{t('style.optionTight', { value: '1.25' })}</option>
                <option value="1.375" translate="no">1.375</option>
                <option value="1.5">{t('style.optionNormal', { value: '1.5' })}</option>
                <option value="1.625" translate="no">1.625</option>
                <option value="1.75">{t('style.optionRelaxed', { value: '1.75' })}</option>
                <option value="2">{t('style.optionLoose', { value: '2' })}</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('style.letterSpacing')}
              </label>
              <select
                value={styles.typography.letterSpacing}
                onChange={(e) => handleTypographyChange('letterSpacing', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="-0.02em">{t('style.optionTight', { value: '-0.02em' })}</option>
                <option value="-0.01em" translate="no">-0.01em</option>
                <option value="0">{t('style.optionNormal', { value: '0' })}</option>
                <option value="0.01em" translate="no">0.01em</option>
                <option value="0.02em" translate="no">0.02em</option>
                <option value="0.05em">{t('style.optionWide', { value: '0.05em' })}</option>
              </select>
            </div>
          </div>
        )}

        {/* Spacing Tab */}
        {activeTab === 'spacing' && (
          <div className="space-y-4">
            <SectionHeader
              title={t('style.spacingScale')}
              subtitle={t('style.consistentSpacingValues')}
            />
            <div className="grid grid-cols-2 gap-3">
              {[
                { key: 'spacingXs', label: 'XS' },
                { key: 'spacingSm', label: t('style.small') },
                { key: 'spacingMd', label: t('style.medium') },
                { key: 'spacingLg', label: t('style.large') },
                { key: 'spacingXl', label: 'XL' },
                { key: 'spacing2xl', label: '2XL' },
              ].map(({ key, label }) => (
                <div key={key}>
                  <label className="mb-1.5 block text-xs text-subtle">{label}</label>
                  <select
                    value={styles.spacing[key as keyof typeof styles.spacing]}
                    onChange={(e) => handleSpacingChange(key, e.target.value)}
                    className="w-full rounded-md border border-line-strong px-2 py-1.5 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                  >
                    <option value="2px" translate="no">2px</option>
                    <option value="4px" translate="no">4px</option>
                    <option value="8px" translate="no">8px</option>
                    <option value="12px" translate="no">12px</option>
                    <option value="16px" translate="no">16px</option>
                    <option value="20px" translate="no">20px</option>
                    <option value="24px" translate="no">24px</option>
                    <option value="32px" translate="no">32px</option>
                    <option value="48px" translate="no">48px</option>
                  </select>
                </div>
              ))}
            </div>

            <SectionHeader
              title={t('style.borderRadius')}
              subtitle={t('style.cornerRadiusForButtonsCardsAndInputs')}
            />
            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('style.smallRadius')}
                </label>
                <select
                  value={styles.spacing.borderRadiusSm}
                  onChange={(e) => handleSpacingChange('borderRadiusSm', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="2px" translate="no">2px</option>
                  <option value="4px" translate="no">4px</option>
                  <option value="6px" translate="no">6px</option>
                  <option value="8px" translate="no">8px</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('style.defaultRadius')}
                </label>
                <select
                  value={styles.spacing.borderRadius}
                  onChange={(e) => handleSpacingChange('borderRadius', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="4px" translate="no">4px</option>
                  <option value="6px" translate="no">6px</option>
                  <option value="8px" translate="no">8px</option>
                  <option value="10px" translate="no">10px</option>
                  <option value="12px" translate="no">12px</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('style.largeRadius')}
                </label>
                <select
                  value={styles.spacing.borderRadiusLg}
                  onChange={(e) => handleSpacingChange('borderRadiusLg', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="6px" translate="no">6px</option>
                  <option value="8px" translate="no">8px</option>
                  <option value="10px" translate="no">10px</option>
                  <option value="12px" translate="no">12px</option>
                  <option value="16px" translate="no">16px</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-sm font-medium text-muted">
                  {t('style.fullRadiusPills')}
                </label>
                <select
                  value={styles.spacing.borderRadiusFull}
                  onChange={(e) => handleSpacingChange('borderRadiusFull', e.target.value)}
                  className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                >
                  <option value="9998px" translate="no">9998px</option>
                  <option value="9999px" translate="no">9999px</option>
                  <option value="10000px" translate="no">10000px</option>
                </select>
              </div>
            </div>
          </div>
        )}

        {/* Borders Tab */}
        {activeTab === 'borders' && (
          <div className="space-y-4">
            <SectionHeader
              title={t('style.borderStyles')}
              subtitle={t('style.defaultBorderAppearance')}
            />
            <ColorField
              label={t('style.borderColor')}
              value={styles.borders.borderColor}
              onChange={(v) => handleBorderChange('borderColor', v)}
              description={t('style.defaultBorderColor')}
            />
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('style.borderWidth')}
              </label>
              <select
                value={styles.borders.borderWidth}
                onChange={(e) => handleBorderChange('borderWidth', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="0">{t('style.none')}</option>
                <option value="1px" translate="no">1px</option>
                <option value="2px" translate="no">2px</option>
              </select>
            </div>

            <SectionHeader
              title={t('style.focusState')}
              subtitle={t('style.borderWhenInputIsFocused')}
            />
            <ColorField
              label={t('style.focusBorderColor')}
              value={styles.borders.borderColorFocus}
              onChange={(v) => handleBorderChange('borderColorFocus', v)}
              description={t('style.borderColorOnFocus')}
            />
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('style.focusBorderWidth')}
              </label>
              <select
                value={styles.borders.borderWidthFocus}
                onChange={(e) => handleBorderChange('borderWidthFocus', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="1px" translate="no">1px</option>
                <option value="2px" translate="no">2px</option>
                <option value="3px" translate="no">3px</option>
              </select>
            </div>

            <SectionHeader
              title={t('style.errorState')}
              subtitle={t('style.borderWhenValidationFails')}
            />
            <ColorField
              label={t('style.errorBorderColor')}
              value={styles.borders.borderColorError}
              onChange={(v) => handleBorderChange('borderColorError', v)}
              description={t('style.borderColorOnError')}
            />
            <div>
              <label className="mb-1.5 block text-sm font-medium text-muted">
                {t('style.errorBorderWidth')}
              </label>
              <select
                value={styles.borders.borderWidthError}
                onChange={(e) => handleBorderChange('borderWidthError', e.target.value)}
                className="w-full rounded-md border border-line-strong px-3 py-2 text-sm shadow-sm focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              >
                <option value="1px" translate="no">1px</option>
                <option value="2px" translate="no">2px</option>
                <option value="3px" translate="no">3px</option>
              </select>
            </div>
          </div>
        )}

        {/* Shadows Tab */}
        {activeTab === 'shadows' && (
          <div className="space-y-4">
            <SectionHeader
              title={t('style.boxShadows')}
              subtitle={t('style.elevationAndDepthEffects')}
            />
            {[
              { key: 'shadowSm', label: t('style.small'), description: t('style.subtleElevation') },
              { key: 'shadow', label: t('style.default'), description: t('style.standardElevation') },
              { key: 'shadowMd', label: t('style.medium'), description: t('style.cardElevation') },
              { key: 'shadowLg', label: t('style.large'), description: t('style.modalElevation') },
              { key: 'shadowXl', label: t('style.extraLarge'), description: t('style.popoverElevation') },
            ].map(({ key, label, description }) => (
              <div key={key} className="rounded-lg border border-line p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-medium text-muted">{label}</span>
                  <span className="text-xs text-subtle">{description}</span>
                </div>
                <div
                  className="h-12 w-full rounded"
                  style={{ boxShadow: styles.shadows[key as keyof typeof styles.shadows] as string }}
                />
                <input
                  type="text"
                  dir="ltr"
                  value={styles.shadows[key as keyof typeof styles.shadows]}
                  onChange={(e) => handleShadowChange(key, e.target.value)}
                  className="mt-2 w-full rounded-md border border-line-strong px-2 py-1 text-xs font-mono text-muted focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
                />
              </div>
            ))}

            <SectionHeader
              title={t('style.specialShadows')}
              subtitle={t('style.shadowsForSpecificUseCases')}
            />
            <div className="rounded-lg border border-line p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-muted">{t('style.focusShadow')}</span>
                <span className="text-xs text-subtle">{t('style.inputFocusRing')}</span>
              </div>
              <div
                className="h-12 w-full rounded border-2 border-accent"
                style={{ boxShadow: styles.shadows.shadowFocus }}
              />
              <input
                type="text"
                dir="ltr"
                value={styles.shadows.shadowFocus}
                onChange={(e) => handleShadowChange('shadowFocus', e.target.value)}
                className="mt-2 w-full rounded-md border border-line-strong px-2 py-1 text-xs font-mono text-muted focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
            <div className="rounded-lg border border-line p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-muted">{t('style.cardShadow')}</span>
                <span className="text-xs text-subtle">{t('style.loginCard')}</span>
              </div>
              <div
                className="h-12 w-full rounded"
                style={{ boxShadow: styles.shadows.shadowCard }}
              />
              <input
                type="text"
                dir="ltr"
                value={styles.shadows.shadowCard}
                onChange={(e) => handleShadowChange('shadowCard', e.target.value)}
                className="mt-2 w-full rounded-md border border-line-strong px-2 py-1 text-xs font-mono text-muted focus:border-accent focus:ring-1 focus:ring-accent focus:outline-none"
              />
            </div>
          </div>
        )}

        {/* Logo Tab */}
        {activeTab === 'logo' && (
          <div className="space-y-6">
            <SectionHeader
              title={t('style.logoAndBranding')}
              subtitle={t('style.uploadAndCustomizeYourBrandLogo')}
            />
            <ImageUploader
              assets={assets}
              onAssetsChange={onAssetsChange}
              uploadType="logo"
              label={t('style.logo')}
              description={t('style.uploadYourBrandLogoPngJpgSvg')}
              currentUrl={assets.logoUrl}
            />
            <div className="pt-4">
              <SectionHeader
                title={t('style.logoSize')}
                subtitle={t('style.adjustTheLogoDisplaySize')}
              />
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted">{t('style.small')}</span>
                  <span className="text-xs text-subtle">{t('style.maxWidth', { width: 80 })}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted">{t('style.medium')}</span>
                  <span className="text-xs text-subtle">{t('style.maxWidth', { width: 120 })}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-muted">{t('style.large')}</span>
                  <span className="text-xs text-subtle">{t('style.maxWidth', { width: 180 })}</span>
                </div>
              </div>
            </div>
            <div className="pt-4">
              <SectionHeader
                title={t('style.logoPreview')}
                subtitle={t('style.seeHowYourLogoAppearsOnTheLoginPage')}
              />
              <div className="rounded-lg border border-line bg-sunken p-4">
                <div className="flex flex-col items-center gap-4">
                  {assets.logoUrl ? (
                    <img
                      src={assets.logoUrl}
                      alt={assets.logoAlt || t('style.logoPreviewAlt')}
                      className="max-h-16 max-w-32 rounded object-contain"
                    />
                  ) : (
                    <div className="flex h-16 w-32 items-center justify-center rounded bg-active text-sm text-subtle">
                      {t('style.noLogo')}
                    </div>
                  )}
                  <span className="text-xs text-subtle">
                    {assets.logoUrl ? t('style.logoShown') : t('style.logoHint')}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
