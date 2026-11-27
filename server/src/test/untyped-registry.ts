import {
  MethodRegistry,
  type CallHandler,
  type StreamHandler,
  type MethodEntry,
} from '../transport/registry.ts';

type UntypedRegistration = {
  call(name: string, handler: CallHandler): MethodRegistry & UntypedRegistration;
  stream(name: string, handler: StreamHandler): MethodRegistry & UntypedRegistration;
};

/** Explicit raw registration bridge; production registrations always parse. */
class RawTestRegistry extends MethodRegistry {
  static add(registry: MethodRegistry, name: string, entry: MethodEntry): MethodRegistry {
    // Structurally identical, but TS requires the subclass receiver for protected access.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
    return (registry as RawTestRegistry).addEntry(name, entry);
  }
}

/** Test-only view for synthetic or deliberately partial method fixtures. */
export function untypedRegistryForTest(
  registry: MethodRegistry = new MethodRegistry(),
): MethodRegistry & UntypedRegistration {
  const view = new Proxy(registry, {
    get(target, property) {
      if (property === 'call') return (name: string, handler: CallHandler) => {
        RawTestRegistry.add(target, name, { kind: 'call', handler });
        return view;
      };
      if (property === 'stream') return (name: string, handler: StreamHandler) => {
        RawTestRegistry.add(target, name, { kind: 'stream', handler });
        return view;
      };
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) as unknown : value;
    },
  }) as MethodRegistry & UntypedRegistration;
  return view;
}

/** Register one synthetic or deliberately partial call fixture. */
export function registerUntypedForTest(
  registry: MethodRegistry,
  name: string,
  handler: CallHandler,
): MethodRegistry {
  return RawTestRegistry.add(registry, name, { kind: 'call', handler });
}

/** Register one synthetic or deliberately off-contract stream fixture. */
export function registerUntypedStreamForTest(
  registry: MethodRegistry,
  name: string,
  handler: StreamHandler,
): MethodRegistry {
  return RawTestRegistry.add(registry, name, { kind: 'stream', handler });
}
