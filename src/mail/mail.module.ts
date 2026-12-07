import { Module } from '@nestjs/common';
import { MailService } from './mail.service';

/**
 * Infrastructure rather than a feature: no controller, no routes, no entity.
 * It is a module so the service can be injected and swapped in a test.
 */
@Module({
  providers: [MailService],
  exports: [MailService],
})
export class MailModule {}
