ALTER TABLE managed_runner ADD COLUMN vm_shape boolean NOT NULL DEFAULT false;
ALTER TABLE managed_runner_capacity
  ADD COLUMN kvm_slots integer NOT NULL DEFAULT 0 CHECK (kvm_slots >= 0),
  ADD COLUMN kvm_slots_reserved integer NOT NULL DEFAULT 0 CHECK (kvm_slots_reserved >= 0);
