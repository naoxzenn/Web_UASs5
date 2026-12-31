import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../common/decorators/current-user.decorator.js';
import {
  DeleteMediaAssetDto,
  GenerateUploadSignatureDto,
  MediaAssetQueryDto,
} from './dto/media.dto.js';
import { MediaService, type UploadedFileInput } from './media.service.js';

@ApiTags('Media')
@ApiBearerAuth()
@Controller('media')
export class MediaController {
  constructor(private readonly mediaService: MediaService) {}

  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @Post('upload-signature')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Generate a signed Cloudinary upload signature with folder isolation (never returns apiSecret)',
  })
  generateSignature(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: GenerateUploadSignatureDto,
  ) {
    return this.mediaService.generateUploadSignature(user, dto);
  }

  @Get('assets')
  @ApiOperation({
    summary: 'Get stored Cloudinary asset metadata by publicId (ownership verified)',
  })
  getAssetInfo(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: MediaAssetQueryDto,
  ) {
    return this.mediaService.getAssetInfo(user, query.publicId);
  }

  @Delete('assets')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Delete an unreferenced Cloudinary asset by publicId (ownership verified)',
  })
  deleteAsset(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DeleteMediaAssetDto,
  ) {
    return this.mediaService.deleteAsset(user, dto.publicId);
  }

  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @Post('images')
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
      },
    },
  })
  @ApiOperation({ summary: 'Direct server-side image upload to Cloudinary' })
  uploadImage(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: UploadedFileInput | undefined,
  ) {
    return this.mediaService.uploadImage(file, user);
  }

  @Delete('images/:publicId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Delete an unreferenced image from Cloudinary by publicId (ownership verified)',
  })
  deleteImage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('publicId') publicId: string,
  ) {
    return this.mediaService.deleteAsset(user, publicId);
  }
}
