import {
  Controller,
  Post,
  Get,
  Put,
  Delete,
  Body,
  Param,
  Req,
  UseGuards,
  HttpCode,
  HttpStatus,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import {
  RateLimitGuard,
  RateLimitByIp,
} from '../rate-limit/rate-limit.guard.js';
import type { Request } from 'express';
import type { Realm } from '@prisma/client';
import { resolveClientIp } from '../common/utils/proxy-ip.util.js';
import { RegistrationService } from './registration.service.js';
import { policyLink, publicField } from './registration-fields.js';
import { RealmGuard } from '../common/guards/realm.guard.js';
import { CurrentRealm } from '../common/decorators/current-realm.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { AdminApiKeyGuard } from '../common/guards/admin-api-key.guard.js';
import {
  ApiPagination,
  Pagination,
  type PageRequest,
  type PaginationOptions,
  PaginateList,
} from '../common/dto/pagination.dto.js';
import {
  RegisterDto,
  VerifyEmailDto,
  ResendVerificationDto,
  ApproveRegistrationDto,
  RejectRegistrationDto,
} from './dto/register.dto.js';
import {
  CreateRegistrationFieldDto,
  UpdateRegistrationFieldDto,
} from './dto/registration-field.dto.js';

/** GET /registration/pending: 20 by default, up to 1000. */
const PENDING_PAGE: PaginationOptions = { defaultMax: 20, maxCap: 1000 };

@ApiTags('Registration')
@Controller('realms/:realmName/registration')
@UseGuards(RealmGuard)
export class RegistrationController {
  constructor(private readonly registrationService: RegistrationService) {}

  // ─── Public Endpoints ───────────────────────────────────────

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  @ApiOperation({ summary: 'Register a new user' })
  @ApiResponse({ status: 201, description: 'User registered successfully' })
  @ApiResponse({
    status: 400,
    description:
      'Invalid input, or the realm requires CAPTCHA and `captchaToken` is missing or fails verification. For registration field errors, `message` is an array with one entry per missing or invalid `attributes.<name>`.',
  })
  @ApiResponse({ status: 403, description: 'Registration is disabled' })
  @ApiResponse({ status: 409, description: 'Username or email already exists' })
  @ApiResponse({
    status: 503,
    description:
      'The realm requires CAPTCHA but its configuration is incomplete, or the provider is unreachable',
  })
  async register(
    @CurrentRealm() realm: Realm,
    @Body() dto: RegisterDto,
    @Req() req: Request,
  ) {
    // Validate terms acceptance if required
    if (policyLink(realm, 'termsOfServiceUrl') && !dto.acceptTerms) {
      throw new BadRequestException('You must accept the terms of service');
    }

    // CAPTCHA follows the realm's settings only. A `captchaProvider` query
    // parameter (accepted by earlier versions) is ignored.
    const result = await this.registrationService.register(realm, dto, {
      remoteIp: resolveClientIp(req),
    });

    return {
      message: result.requiresApproval
        ? 'Registration submitted successfully. Your account will be activated after admin approval.'
        : result.emailSent
          ? 'Registration successful! Please check your email to verify your account.'
          : realm.requireEmailVerification
            ? 'Registration successful. An administrator must verify your email address before you can sign in.'
            : 'Registration successful. You can now sign in.',
      userId: result.userId,
      requiresApproval: result.requiresApproval,
      emailSent: result.emailSent,
    };
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  @ApiOperation({ summary: 'Verify email address with token' })
  @ApiResponse({ status: 200, description: 'Email verified successfully' })
  @ApiResponse({ status: 400, description: 'Invalid or expired token' })
  async verifyEmail(@CurrentRealm() realm: Realm, @Body() dto: VerifyEmailDto) {
    const result = await this.registrationService.verifyEmail(realm, dto.token);

    if (!result.success) {
      throw new BadRequestException('Invalid or expired verification token');
    }

    return {
      message: 'Email verified successfully. You can now log in.',
      userId: result.userId,
    };
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @Public()
  @UseGuards(RateLimitGuard)
  @RateLimitByIp()
  @ApiOperation({ summary: 'Resend email verification' })
  @ApiResponse({ status: 200, description: 'Verification email sent' })
  async resendVerification(
    @CurrentRealm() realm: Realm,
    @Body() dto: ResendVerificationDto,
  ) {
    const _result = await this.registrationService.resendVerificationEmail(
      realm,
      dto.email,
    );

    // Always return success to prevent email enumeration
    return {
      message:
        'If that email exists and is unverified, a verification email has been sent.',
    };
  }

  // ─── Public Registration Fields ───────────────────────────────────────

  @Get('fields')
  @Public()
  @SkipThrottle()
  @ApiOperation({ summary: 'Get enabled registration fields for a realm' })
  @ApiResponse({
    status: 200,
    description: 'List of enabled registration fields',
  })
  async getPublicRegistrationFields(@CurrentRealm() realm: Realm) {
    const fields =
      await this.registrationService.getEnabledRegistrationFields(realm);
    return fields.map(publicField).map((f) => ({
      name: f.name,
      displayName: f.displayName,
      type: f.type,
      required: f.required,
      placeholder: f.placeholder,
      helpText: f.helpText,
      options: f.options,
      validationPattern: f.validationPattern ?? null,
      defaultValue: f.type === 'password' ? null : (f.defaultValue ?? null),
    }));
  }

  // ─── Admin Endpoints ───────────────────────────────────────

  @Get('pending')
  @UseGuards(AdminApiKeyGuard)
  @ApiOperation({ summary: 'Get pending registrations' })
  @ApiBearerAuth()
  @ApiPagination(PENDING_PAGE)
  @ApiResponse({ status: 200, description: 'List of pending registrations' })
  @ApiResponse({ status: 400, description: 'Invalid first or max' })
  async getPendingRegistrations(
    @CurrentRealm() realm: Realm,
    @Pagination(PENDING_PAGE) page: PageRequest = { first: 0, max: 20 },
  ) {
    return this.registrationService.getPendingRegistrations(
      realm,
      page.first,
      page.max,
    );
  }

  @Post('approve/:userId')
  @UseGuards(AdminApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve a pending registration' })
  @ApiBearerAuth()
  @ApiResponse({ status: 200, description: 'Registration approved' })
  @ApiResponse({ status: 404, description: 'Pending registration not found' })
  async approveRegistration(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Body() dto: ApproveRegistrationDto,
  ) {
    return this.registrationService.approveRegistration(realm, userId, dto);
  }

  @Post('reject/:userId')
  @UseGuards(AdminApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject a pending registration' })
  @ApiBearerAuth()
  @ApiResponse({ status: 200, description: 'Registration rejected' })
  @ApiResponse({ status: 404, description: 'Pending registration not found' })
  async rejectRegistration(
    @CurrentRealm() realm: Realm,
    @Param('userId') userId: string,
    @Body() dto: RejectRegistrationDto,
  ) {
    return this.registrationService.rejectRegistration(realm, userId, dto);
  }

  // ─── Admin Registration Fields CRUD ───────────────────────────────────────

  @Get('admin/fields')
  @PaginateList()
  @UseGuards(AdminApiKeyGuard)
  @ApiOperation({ summary: 'Get all registration fields (admin)' })
  @ApiBearerAuth()
  @ApiResponse({ status: 200, description: 'List of all registration fields' })
  async getAllRegistrationFields(@CurrentRealm() realm: Realm) {
    return this.registrationService.getRegistrationFields(realm);
  }

  @Post('admin/fields')
  @UseGuards(AdminApiKeyGuard)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a new registration field' })
  @ApiBearerAuth()
  @ApiResponse({ status: 201, description: 'Registration field created' })
  async createRegistrationField(
    @CurrentRealm() realm: Realm,
    @Body() dto: CreateRegistrationFieldDto,
  ) {
    return this.registrationService.createRegistrationField(realm, dto);
  }

  @Put('admin/fields/:fieldId')
  @UseGuards(AdminApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update a registration field' })
  @ApiBearerAuth()
  @ApiResponse({ status: 200, description: 'Registration field updated' })
  @ApiResponse({ status: 404, description: 'Registration field not found' })
  async updateRegistrationField(
    @CurrentRealm() realm: Realm,
    @Param('fieldId') fieldId: string,
    @Body() dto: UpdateRegistrationFieldDto,
  ) {
    return this.registrationService.updateRegistrationField(
      realm,
      fieldId,
      dto,
    );
  }

  @Delete('admin/fields/:fieldId')
  @UseGuards(AdminApiKeyGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a registration field' })
  @ApiBearerAuth()
  @ApiResponse({ status: 204, description: 'Registration field deleted' })
  @ApiResponse({ status: 404, description: 'Registration field not found' })
  async deleteRegistrationField(
    @CurrentRealm() realm: Realm,
    @Param('fieldId') fieldId: string,
  ) {
    await this.registrationService.deleteRegistrationField(realm, fieldId);
    return { deleted: true };
  }
}
