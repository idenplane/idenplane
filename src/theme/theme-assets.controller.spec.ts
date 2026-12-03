import { NotFoundException } from '@nestjs/common';
import { ThemeAssetsController } from './theme-assets.controller.js';

describe('ThemeAssetsController', () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  let uploads: { getAsset: jest.Mock };
  let controller: ThemeAssetsController;
  let res: { setHeader: jest.Mock; type: jest.Mock; send: jest.Mock };

  beforeEach(() => {
    uploads = {
      getAsset: jest
        .fn()
        .mockResolvedValue({ mimeType: 'image/svg+xml', data: svg }),
    };
    controller = new ThemeAssetsController(uploads as never);
    res = { setHeader: jest.fn(), type: jest.fn(), send: jest.fn() };
  });

  it('serves the stored file, inert and cacheable', async () => {
    await controller.serve('realm-1', '1-a-logo.svg', res as never);
    expect(uploads.getAsset).toHaveBeenCalledWith('realm-1', '1-a-logo.svg');
    const headers = Object.fromEntries(
      res.setHeader.mock.calls as Array<[string, string]>,
    );
    expect(headers['Content-Security-Policy']).toContain('sandbox');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Cache-Control']).toContain('immutable');
    expect(res.type).toHaveBeenCalledWith('image/svg+xml');
    expect(res.send).toHaveBeenCalledWith(svg);
  });

  it('answers 404 for an unknown file', async () => {
    uploads.getAsset.mockResolvedValue(null);
    await expect(
      controller.serve('realm-1', 'missing.png', res as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(res.send).not.toHaveBeenCalled();
  });
});
