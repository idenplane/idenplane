import { useState, useRef, type DragEvent, type ChangeEvent } from 'react';
import type { ThemeAssets } from '../../types/theme';
import { useT } from '../../i18n';

interface ImageUploaderProps {
  assets: ThemeAssets;
  onAssetsChange: (assets: ThemeAssets) => void;
  uploadType?: 'logo' | 'background' | 'favicon';
  currentUrl?: string | null;
  label?: string;
  description?: string;
  maxSizeMB?: number;
}

const ACCEPTED_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/svg+xml',
  'image/webp',
];

/**
 * Whether a URL may be shown as the preview image: an image data URL (a file
 * just chosen), a web URL or a path on this server. Anything else
 * (`javascript:`, other data URLs) is never put in `src` (CodeQL
 * js/xss-through-dom).
 */
function isPreviewableImageUrl(url: string | null | undefined): url is string {
  if (typeof url !== 'string') return false;
  return (
    url.startsWith('data:image/') ||
    url.startsWith('https://') ||
    url.startsWith('http://') ||
    (url.startsWith('/') && !url.startsWith('//'))
  );
}

export default function ImageUploader({
  assets,
  onAssetsChange,
  uploadType = 'logo',
  currentUrl,
  label: labelProp,
  description: descriptionProp,
  maxSizeMB = 5,
}: ImageUploaderProps) {
  const { t } = useT('theme-builder');
  const label = labelProp ?? t('uploader.label');
  const description = descriptionProp ?? t('uploader.description');
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(
    currentUrl || null,
  );
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const validateFile = (file: File): string | null => {
    if (!ACCEPTED_IMAGE_TYPES.includes(file.type)) {
      return t('uploader.invalidType', {
        types: ACCEPTED_IMAGE_TYPES.map((type) =>
          type.split('/')[1].toUpperCase(),
        ).join(', '),
      });
    }
    const maxSizeBytes = maxSizeMB * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      return t('uploader.tooLarge', { size: maxSizeMB });
    }
    return null;
  };

  const processFile = (file: File) => {
    if (isUploading) return;
    setStatus(null);
    const validationError = validateFile(file);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    setIsUploading(true);

    setTimeout(() => {
      const reader = new FileReader();
      reader.onerror = () => {
        setIsUploading(false);
        setError(t('uploader.readFailed'));
      };
      reader.onload = (e) => {
        const dataUrl = e.target?.result as string;
        setIsUploading(false);
        // Only ever render an image data URL — guards against the FileReader
        // result being interpreted as anything but an image (CodeQL
        // js/xss-through-dom).
        if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
          setError(t('uploader.readFailed'));
          return;
        }
        setPreviewUrl(dataUrl);
        setStatus(t('uploader.ready'));

        // Update assets based on upload type
        const updatedAssets = { ...assets };
        switch (uploadType) {
          case 'logo':
            updatedAssets.logoUrl = dataUrl;
            updatedAssets.logoAlt = file.name.replace(/\.[^/.]+$/, '');
            break;
          case 'background':
            updatedAssets.backgroundImageUrl = dataUrl;
            break;
          case 'favicon':
            updatedAssets.faviconUrl = dataUrl;
            break;
        }
        onAssetsChange(updatedAssets);
      };
      reader.readAsDataURL(file);
    }, 500);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const files = e.dataTransfer.files;
    if (files && files.length > 0) {
      processFile(files[0]);
    }
  };

  const handleFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      processFile(files[0]);
    }
  };

  const handleClick = () => {
    fileInputRef.current?.click();
  };

  const handleRemove = () => {
    setPreviewUrl(null);
    setError(null);
    setStatus(t('uploader.removed'));

    const updatedAssets = { ...assets };
    switch (uploadType) {
      case 'logo':
        updatedAssets.logoUrl = null;
        updatedAssets.logoAlt = null;
        break;
      case 'background':
        updatedAssets.backgroundImageUrl = null;
        break;
      case 'favicon':
        updatedAssets.faviconUrl = null;
        break;
    }
    onAssetsChange(updatedAssets);

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  return (
    <div className="flex flex-col gap-2">
      {label && (
        <label className="text-sm font-medium text-muted">{label}</label>
      )}

      {/* Upload Zone */}
      <div
        data-testid={`image-uploader-${uploadType}`}
        aria-busy={isUploading}
        onClick={handleClick}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        className={`
          relative flex flex-col items-center justify-center rounded-lg border-2 border-dashed p-6 transition-all cursor-pointer
          ${isDragging ? 'border-accent bg-accent-soft' : 'border-line-strong hover:border-indigo-400 hover:bg-hover'}
          ${previewUrl ? 'border-solid border-accent-soft bg-accent-soft/50' : ''}
        `}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept={ACCEPTED_IMAGE_TYPES.join(',')}
          disabled={isUploading}
          onChange={handleFileSelect}
          className="hidden"
          data-testid={`image-uploader-input-${uploadType}`}
        />

        {isUploading ? (
          <div className="flex flex-col items-center gap-2">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-accent-soft border-t-indigo-600" />
            <p className="text-sm text-subtle">{t('uploader.uploading')}</p>
          </div>
        ) : isPreviewableImageUrl(previewUrl) ? (
          <div className="flex flex-col items-center gap-4">
            <div className="relative">
              <img
                src={previewUrl}
                alt={t('uploader.previewAlt')}
                className="max-h-32 max-w-full rounded-lg object-contain"
                data-testid={`image-uploader-preview-${uploadType}`}
              />
            </div>
            <p className="text-xs text-subtle">{t('uploader.replace')}</p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <svg
              className="h-12 w-12 text-subtle"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
              />
            </svg>
            <div className="text-center">
              <p className="text-sm font-medium text-muted">{description}</p>
              <p className="text-xs text-subtle mt-1">
                {t('uploader.formats', { size: maxSizeMB })}
              </p>
            </div>
          </div>
        )}
      </div>

      {status && (
        <p role="status" className="text-sm text-success-fg">
          {status}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="text-sm text-danger"
          data-testid={`image-uploader-error-${uploadType}`}
        >
          {error}
        </p>
      )}

      {/* Remove Button */}
      {previewUrl && (
        <button
          type="button"
          disabled={isUploading}
          onClick={(e) => {
            e.stopPropagation();
            handleRemove();
          }}
          className="text-sm text-danger hover:text-danger-fg"
          data-testid={`image-uploader-remove-${uploadType}`}
        >
          {t('uploader.remove')}
        </button>
      )}
    </div>
  );
}
