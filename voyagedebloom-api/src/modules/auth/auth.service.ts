import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  OAuthProvider,
  UserRole,
  UserStatus,
  type User,
} from '@prisma/client';
import * as argon2 from 'argon2';
import { OAuth2Client } from 'google-auth-library';
import {
  generateOpaqueToken,
  sha256,
} from '../../common/utils/crypto.util.js';
import { PrismaService } from '../../database/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { MailService } from '../mail/mail.service.js';
import type {
  ForgotPasswordDto,
  GoogleAuthDto,
  LoginDto,
  RefreshTokenDto,
  RegisterDto,
  ResetPasswordDto,
  VerifyEmailDto,
} from './dto/auth.dto.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
}

export interface AuthResult {
  user: {
    id: string;
    email: string;
    fullName: string;
    role: UserRole;
    status: UserStatus;
    emailVerifiedAt: Date | null;
    partnerId: string | null;
  };
  tokens: AuthTokens;
}

export interface RegisterResult {
  user: AuthResult['user'];
  tokens: null;
  requiresEmailVerification: true;
}

@Injectable()
export class AuthService {
  private readonly googleClient: OAuth2Client | null;
  private readonly googleClientId?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly auditService: AuditService,
  ) {
    this.googleClientId = this.configService.get<string>('google.clientId');
    this.googleClient = this.googleClientId
      ? new OAuth2Client(this.googleClientId)
      : null;
  }

  async register(
    dto: RegisterDto,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<RegisterResult> {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictException('Email is already registered');
    }

    const passwordHash = await argon2.hash(dto.password, {
      type: argon2.argon2id,
    });

    const verificationToken = generateOpaqueToken(32);
    const verificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const user = await this.prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          passwordHash,
          fullName: dto.fullName.trim(),
          phone: dto.phone?.trim() ?? null,
          role: UserRole.CUSTOMER,
          status: UserStatus.PENDING_VERIFICATION,
        },
      });

      await tx.emailVerificationToken.create({
        data: {
          userId: created.id,
          tokenHash: sha256(verificationToken),
          expiresAt: verificationExpiresAt,
        },
      });

      await this.auditService.log(
        {
          actorId: created.id,
          actorRole: created.role,
          action: 'AUTH_REGISTER',
          entityType: 'User',
          entityId: created.id,
          ipAddress: meta?.ipAddress,
          userAgent: meta?.userAgent,
        },
        tx,
      );

      return created;
    });

    await this.mailService.sendEmailVerification(
      user.email,
      user.fullName,
      verificationToken,
    );

    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        status: user.status,
        emailVerifiedAt: user.emailVerifiedAt,
        partnerId: null,
      },
      tokens: null,
      requiresEmailVerification: true,
    };
  }

  async login(
    dto: LoginDto,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthResult> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { partner: { select: { id: true } } },
    });

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const validPassword = await argon2.verify(user.passwordHash, dto.password);
    if (!validPassword) {
      await this.auditService.log({
        actorId: user.id,
        actorRole: user.role,
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'User',
        entityId: user.id,
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
      throw new UnauthorizedException('Invalid email or password');
    }

    if (user.status === UserStatus.PENDING_VERIFICATION) {
      throw new ForbiddenException(
        'Please verify your email address before logging in',
      );
    }

    if (user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException('Your account has been suspended');
    }

    const partnerId = user.partner?.id ?? null;
    const tokens = await this.issueTokenPair(user, partnerId, meta);

    await this.auditService.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'AUTH_LOGIN',
      entityType: 'User',
      entityId: user.id,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return this.formatAuthResult(user, partnerId, tokens);
  }

  async loginWithGoogle(
    dto: GoogleAuthDto,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthResult> {
    if (!this.googleClient || !this.googleClientId) {
      throw new ServiceUnavailableException(
        'Google OAuth is not configured on this server',
      );
    }

    let payload;
    try {
      const ticket = await this.googleClient.verifyIdToken({
        idToken: dto.idToken,
        audience: this.googleClientId,
      });
      payload = ticket.getPayload();
    } catch {
      throw new UnauthorizedException('Invalid Google ID token');
    }

    if (!payload || !payload.sub || !payload.email || !payload.email_verified) {
      throw new UnauthorizedException(
        'Google account email must be verified',
      );
    }

    const email = payload.email.trim().toLowerCase();
    const providerUserId = payload.sub;

    const existingOAuth = await this.prisma.oAuthIdentity.findUnique({
      where: {
        provider_providerUserId: {
          provider: OAuthProvider.GOOGLE,
          providerUserId,
        },
      },
      include: {
        user: { include: { partner: { select: { id: true } } } },
      },
    });

    let user: User;
    let partnerId: string | null = null;

    if (existingOAuth) {
      user = existingOAuth.user;
      partnerId = existingOAuth.user.partner?.id ?? null;
    } else {
      const existingUser = await this.prisma.user.findUnique({
        where: { email },
        include: { partner: { select: { id: true } } },
      });

      if (existingUser) {
        await this.prisma.oAuthIdentity.create({
          data: {
            userId: existingUser.id,
            provider: OAuthProvider.GOOGLE,
            providerUserId,
            email,
          },
        });
        if (!existingUser.emailVerifiedAt) {
          user = await this.prisma.user.update({
            where: { id: existingUser.id },
            data: {
              emailVerifiedAt: new Date(),
              status:
                existingUser.status === UserStatus.PENDING_VERIFICATION
                  ? UserStatus.ACTIVE
                  : existingUser.status,
              avatarUrl: existingUser.avatarUrl ?? payload.picture ?? null,
            },
          });
        } else {
          user = existingUser;
        }
        partnerId = existingUser.partner?.id ?? null;
      } else {
        user = await this.prisma.$transaction(async (tx) => {
          const created = await tx.user.create({
            data: {
              email,
              fullName: payload.name ?? email.split('@')[0],
              avatarUrl: payload.picture ?? null,
              role: UserRole.CUSTOMER,
              status: UserStatus.ACTIVE,
              emailVerifiedAt: new Date(),
            },
          });

          await tx.oAuthIdentity.create({
            data: {
              userId: created.id,
              provider: OAuthProvider.GOOGLE,
              providerUserId,
              email,
            },
          });

          return created;
        });
      }
    }

    if (user.status === UserStatus.PENDING_VERIFICATION) {
      throw new ForbiddenException(
        'Please verify your email address before logging in',
      );
    }

    if (user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException('Your account has been suspended');
    }

    const tokens = await this.issueTokenPair(user, partnerId, meta);
    await this.auditService.log({
      actorId: user.id,
      actorRole: user.role,
      action: 'AUTH_GOOGLE_LOGIN',
      entityType: 'User',
      entityId: user.id,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return this.formatAuthResult(user, partnerId, tokens);
  }

  async refreshTokens(
    dto: RefreshTokenDto,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthResult> {
    const refreshSecret =
      this.configService.get<string>('jwt.refreshSecret') ?? '';
    let payload: { sub?: string; type?: string };
    try {
      payload = await this.jwtService.verifyAsync<{
        sub?: string;
        type?: string;
      }>(dto.refreshToken, { secret: refreshSecret });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (!payload.sub || payload.type !== 'refresh') {
      throw new UnauthorizedException('Invalid refresh token payload');
    }

    const tokenHash = sha256(dto.refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: { include: { partner: { select: { id: true } } } },
      },
    });

    if (!stored) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (stored.revokedAt) {
      // Refresh token reuse detected: revoke all active sessions for this user
      await this.prisma.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    if (stored.expiresAt < new Date()) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    if (stored.user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException(
        stored.user.status === UserStatus.PENDING_VERIFICATION
          ? 'Please verify your email address before continuing'
          : 'Your account has been suspended',
      );
    }

    await this.prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });

    const partnerId = stored.user.partner?.id ?? null;
    const tokens = await this.issueTokenPair(stored.user, partnerId, meta);
    return this.formatAuthResult(stored.user, partnerId, tokens);
  }

  async logout(refreshToken: string, userId: string): Promise<{ loggedOut: true }> {
    const tokenHash = sha256(refreshToken);
    await this.prisma.refreshToken.updateMany({
      where: { tokenHash, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { loggedOut: true };
  }

  async verifyEmail(dto: VerifyEmailDto): Promise<{ verified: true }> {
    const tokenHash = sha256(dto.token);
    const record = await this.prisma.emailVerificationToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('Invalid or expired verification token');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.emailVerificationToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      });

      await tx.user.update({
        where: { id: record.userId },
        data: {
          emailVerifiedAt: new Date(),
          status:
            record.user.status === UserStatus.PENDING_VERIFICATION
              ? UserStatus.ACTIVE
              : record.user.status,
        },
      });
    });

    await this.mailService.sendWelcomeEmail(
      record.user.email,
      record.user.fullName,
    );

    return { verified: true };
  }

  async forgotPassword(dto: ForgotPasswordDto): Promise<{ requested: true }> {
    const email = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });

    if (user && user.status !== UserStatus.SUSPENDED) {
      const resetToken = generateOpaqueToken(32);
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000);

      await this.prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: sha256(resetToken),
          expiresAt,
        },
      });

      await this.mailService.sendPasswordReset(
        user.email,
        user.fullName,
        resetToken,
      );
    }

    return { requested: true };
  }

  async resetPassword(dto: ResetPasswordDto): Promise<{ reset: true }> {
    const tokenHash = sha256(dto.token);
    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
    });

    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('Invalid or expired password reset token');
    }

    const passwordHash = await argon2.hash(dto.newPassword, {
      type: argon2.argon2id,
    });

    await this.prisma.$transaction(async (tx) => {
      await tx.passwordResetToken.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      });

      await tx.user.update({
        where: { id: record.userId },
        data: { passwordHash },
      });

      await tx.refreshToken.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });

    return { reset: true };
  }

  private async issueTokenPair(
    user: User,
    partnerId: string | null,
    meta?: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthTokens> {
    const accessSecret = this.configService.get<string>('jwt.secret') ?? '';
    const expiresIn =
      this.configService.get<string>('jwt.expiresIn') ?? '15m';
    const refreshSecret =
      this.configService.get<string>('jwt.refreshSecret') ?? '';
    const refreshExpiresIn =
      this.configService.get<string>('jwt.refreshExpiresIn') ?? '7d';

    const accessToken = await this.jwtService.signAsync(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
        partnerId,
      },
      {
        secret: accessSecret,
        expiresIn: expiresIn as `${number}m`,
      },
    );

    const refreshToken = await this.jwtService.signAsync(
      {
        sub: user.id,
        jti: generateOpaqueToken(16),
        type: 'refresh',
      },
      {
        secret: refreshSecret,
        expiresIn: refreshExpiresIn as `${number}d`,
      },
    );
    const refreshExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256(refreshToken),
        expiresAt: refreshExpiresAt,
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
      },
    });

    return {
      accessToken,
      refreshToken,
      expiresIn,
    };
  }

  private formatAuthResult(
    user: User,
    partnerId: string | null,
    tokens: AuthTokens,
  ): AuthResult {
    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        status: user.status,
        emailVerifiedAt: user.emailVerifiedAt,
        partnerId,
      },
      tokens,
    };
  }
}
