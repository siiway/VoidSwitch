-- +goose Up
-- Node groups no longer inherit from one another: a group is a plain set of
-- nodes. Inheritance rows (no node_id) carry nothing a member row can express,
-- so they are removed; dropping the column also drops its FK, index and the
-- (group_id, source_group_id) unique constraint.
DELETE FROM public.node_group_members WHERE node_id IS NULL;
ALTER TABLE public.node_group_members DROP COLUMN source_group_id;
ALTER TABLE public.node_group_members ALTER COLUMN node_id SET NOT NULL;

-- +goose Down
ALTER TABLE public.node_group_members ALTER COLUMN node_id DROP NOT NULL;
ALTER TABLE public.node_group_members ADD COLUMN source_group_id integer;
ALTER TABLE public.node_group_members
    ADD CONSTRAINT node_group_members_source_group_id_fkey FOREIGN KEY (source_group_id) REFERENCES public.node_groups(id) ON DELETE CASCADE;
ALTER TABLE public.node_group_members
    ADD CONSTRAINT uq_group_source_group UNIQUE (group_id, source_group_id);
CREATE INDEX ix_node_group_members_source_group_id ON public.node_group_members USING btree (source_group_id);
