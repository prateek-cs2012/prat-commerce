import { BadRequestException } from '@nestjs/common';

export type Input = Record<string, unknown>;

const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function text(input: unknown, name: string, max: number, min = 1): string {
  if (typeof input !== 'string') throw new BadRequestException(`${name} must be text`);
  const result = input.trim();
  if (result.length < min || result.length > max) {
    throw new BadRequestException(`${name} must be between ${min} and ${max} characters`);
  }
  return result;
}

export function optionalText(input: unknown, name: string, max: number): string | null {
  return input == null || input === '' ? null : text(input, name, max);
}

export function email(input: unknown): string {
  const result = text(input, 'email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result)) throw new BadRequestException('Invalid email address');
  return result;
}

export function phone(input: unknown): string | null {
  if (input == null || input === '') return null;
  const result = text(input, 'phone', 16);
  if (!/^\+[1-9]\d{6,14}$/.test(result)) throw new BadRequestException('Phone must use E.164 format');
  return result;
}

export function uuid(input: unknown, name = 'id'): string {
  if (typeof input !== 'string' || !uuidPattern.test(input)) throw new BadRequestException(`Invalid ${name}`);
  return input.toLowerCase();
}

export function slug(input: unknown, name = 'slug'): string {
  const result = text(input, name, 160).toLowerCase();
  if (!slugPattern.test(result)) throw new BadRequestException(`${name} must be a URL-safe slug`);
  return result;
}

export function integer(input: unknown, name: string, minimum: number, maximum: number): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < minimum || input > maximum) {
    throw new BadRequestException(`${name} must be an integer between ${minimum} and ${maximum}`);
  }
  return input;
}

export function boolean(input: unknown, name: string): boolean {
  if (typeof input !== 'boolean') throw new BadRequestException(`${name} must be a boolean`);
  return input;
}

export function object(input: unknown, name: string): Input {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new BadRequestException(`${name} must be an object`);
  return input as Input;
}

export function array(input: unknown, name: string, maximum = 100): unknown[] {
  if (!Array.isArray(input) || input.length > maximum) throw new BadRequestException(`${name} must be an array of at most ${maximum} items`);
  return input;
}

export function oneOf<T extends string>(input: unknown, name: string, values: readonly T[]): T {
  if (typeof input !== 'string' || !values.includes(input as T)) {
    throw new BadRequestException(`${name} must be one of: ${values.join(', ')}`);
  }
  return input as T;
}
