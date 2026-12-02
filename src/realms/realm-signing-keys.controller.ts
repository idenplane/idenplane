import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import { AdminRolesGuard } from '../common/guards/admin-roles.guard.js';
import { RequireAdminRoles } from '../common/decorators/require-admin-roles.decorator.js';
import { RealmSigningKeysService } from './realm-signing-keys.service.js';
import { RotateSigningKeyDto } from './dto/rotate-signing-key.dto.js';

@ApiTags('Realms')
@Controller('admin/realms/:realmName/keys')
@ApiSecurity('admin-api-key')
// RealmGuard puts the realm on the request, so AdminEventInterceptor records
// every rotation and retirement as an admin event of the realm.
@UseGuards(RealmGuard, AdminApiKeyGuard, AdminRolesGuard)
export class RealmSigningKeysController {
  constructor(private readonly keys: RealmSigningKeysService) {}

  @Get()
  @ApiOperation({
    summary: "List a realm's signing keys",
    description:
      'The keys the realm publishes in its JWKS and SAML metadata, the current signing key first and a key the rotation schedule published ahead of time (status next) last. No key material: the public keys are in the JWKS.',
  })
  @ApiResponse({ status: 200, description: 'The published keys' })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  list(@Param('realmName') realmName: string) {
    return this.keys.list(realmName);
  }

  @Get('rotation')
  @ApiOperation({
    summary: "A realm's signing key rotation schedule",
    description:
      'The rotation settings (signingKeyRotationDays, signingKeyPrePublishHours, signingKeyRetainDays: set them with PUT /admin/realms/{realm}), the retention that applies, when the next key is published and when it starts signing, and when each previous key is retired.',
  })
  @ApiResponse({ status: 200, description: 'The rotation schedule' })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  schedule(@Param('realmName') realmName: string) {
    return this.keys.schedule(realmName);
  }

  @Post('rotate')
  @HttpCode(HttpStatus.OK)
  @RequireAdminRoles(['super-admin'])
  @ApiOperation({
    summary: "Rotate a realm's signing key",
    description:
      'Adds a new key, which signs every token, ID token and SAML response from now on (a key the rotation schedule published ahead of time is dropped; the schedule counts from the new key). The previous key stays published and keeps verifying what it signed until it is retired (DELETE .../keys/{kid}); wait at least as long as the longest token lifetime first. With retirePrevious, every other key is retired at once: everything they signed stops verifying, so everyone signs in again (for a key that leaked).',
  })
  @ApiResponse({
    status: 200,
    description:
      'The new current key, the keys retired with it, and the published keys',
  })
  @ApiResponse({ status: 403, description: 'Requires super-admin' })
  @ApiResponse({ status: 404, description: 'Realm not found' })
  rotate(
    @Param('realmName') realmName: string,
    @Body() dto: RotateSigningKeyDto,
  ) {
    return this.keys.rotate(realmName, {
      retirePrevious: dto?.retirePrevious === true,
    });
  }

  @Delete(':kid')
  @RequireAdminRoles(['super-admin'])
  @ApiOperation({
    summary: 'Retire a signing key',
    description:
      'Deletes a key that no longer signs, private half included: it leaves the JWKS and SAML metadata, and nothing it signed verifies any more. The current signing key cannot be retired: rotate first.',
  })
  @ApiResponse({
    status: 200,
    description: 'The retired key and the published keys',
  })
  @ApiResponse({ status: 403, description: 'Requires super-admin' })
  @ApiResponse({ status: 404, description: 'Realm or key not found' })
  @ApiResponse({
    status: 409,
    description: 'The key is the current signing key',
  })
  retire(@Param('realmName') realmName: string, @Param('kid') kid: string) {
    return this.keys.retire(realmName, kid);
  }
}
