import { v } from 'convex/values';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import { adminAction } from '../../auth/model';
import { avatarUploadProblem } from '../../shared/imageUploads';
import { refuse } from '../../shared/refuse';

export const uploadStaffAvatar = adminAction({
	args: { bytes: v.bytes(), contentType: v.string() },
	handler: async (ctx, args): Promise<Id<'_storage'>> => {
		const problem = avatarUploadProblem(args.contentType, args.bytes.byteLength);
		if (problem) refuse('refused', problem);
		const storageId = await ctx.storage.store(new Blob([args.bytes], { type: args.contentType }));
		try {
			await ctx.runMutation(internal.services.commands.registerStaffAvatarUpload.registerStaffAvatarUpload, { storageId });
			return storageId;
		} catch (error) {
			await ctx.storage.delete(storageId);
			throw error;
		}
	}
});
