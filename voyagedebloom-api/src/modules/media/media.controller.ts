import {
  Controller,
  Delete,
  Param,
  Post,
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
import { MediaService, type UploadedFileInput } from './media.service.js';

@ApiTags('Media')
@ApiBearerAuth()
@Controller('media')
export class MediaController {
  constructor(private readonly mediaService: MediaService) {}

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
  @ApiOperation({ summary: 'Upload and validate an image to Cloudinary' })
  uploadImage(@UploadedFile() file: UploadedFileInput | undefined) {
    return this.mediaService.uploadImage(file);
  }

  @Delete('images/:publicId')
  @ApiOperation({ summary: 'Delete an image from Cloudinary by publicId' })
  deleteImage(@Param('publicId') publicId: string) {
    return this.mediaService.deleteImage(publicId);
  }
}
