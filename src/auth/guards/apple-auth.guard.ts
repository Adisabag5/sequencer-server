import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Runs the 'apple' passport strategy. Named for the same reasons
 * GoogleAuthGuard is: a stable reference for `overrideGuard()` in a test, and
 * one name in a stack trace.
 */
@Injectable()
export class AppleAuthGuard extends AuthGuard('apple') {}
