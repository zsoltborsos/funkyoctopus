import {
  MethodRegistry,
  type CallHandler,
  type StreamHandler,
} from '../transport/registry.ts';

type UntypedRegistration = {
  call(name: string, handler: CallHandler): MethodRegistry;
  stream(name: string, handler: StreamHandler): MethodRegistry;
};

/** Test-only view for synthetic or deliberately partial method fixtures. */
export function untypedRegistryForTest(
  registry: MethodRegistry = new MethodRegistry(),
): MethodRegistry & UntypedRegistration {
  return registry;
}

/** Register one synthetic or deliberately partial call fixture. */
export function registerUntypedForTest(
  registry: MethodRegistry,
  name: string,
  handler: CallHandler,
): MethodRegistry {
  return untypedRegistryForTest(registry).call(name, handler);
}

/** Register one synthetic or deliberately off-contract stream fixture. */
export function registerUntypedStreamForTest(
  registry: MethodRegistry,
  name: string,
  handler: StreamHandler,
): MethodRegistry {
  return untypedRegistryForTest(registry).stream(name, handler);
}
