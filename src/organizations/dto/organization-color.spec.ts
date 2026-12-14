import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { CreateOrganizationDto } from './create-organization.dto.js';
import { UpdateOrganizationDto } from './update-organization.dto.js';

describe.each([CreateOrganizationDto, UpdateOrganizationDto])(
  '%p primaryColor',
  (metatype) => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const validate = (primaryColor: unknown) =>
      pipe.transform(
        {
          ...(metatype === CreateOrganizationDto
            ? { name: 'Acme', slug: 'acme' }
            : {}),
          primaryColor,
        },
        { type: 'body', metatype },
      );

    it.each(['#Ab3', '#12aBeF', null])('accepts %j', async (primaryColor) => {
      await expect(validate(primaryColor)).resolves.toMatchObject({ primaryColor });
    });

    it.each(['red', '#12345678', 'abc', '', 123])('rejects %j', async (primaryColor) => {
      await expect(validate(primaryColor)).rejects.toBeInstanceOf(BadRequestException);
    });
  },
);
