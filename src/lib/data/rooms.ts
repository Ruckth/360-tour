import type { LighterPictures } from "@/lib/tour/panoramas";

export interface Hotspot {
	id: string;
	position: [number, number, number];
	targetRoomId: string;
	label: string;
}

export interface Room {
	id: string;
	name: string;
	imagePath: string;
	/** Lighter copies of an uploaded picture; see `panoramaRendition`. */
	lighter?: LighterPictures;
	hotspots: Hotspot[];
}

export const rooms: Room[] = [
	// Tideglass Pool Residence rooms
	{
		id: 'pv-living',
		name: 'Living Area',
		imagePath: '/pool-villa-living.webp',
		hotspots: [
			{ id: 'pv-living-to-pool', position: [300, -30, -200], targetRoomId: 'pv-pool', label: 'Pool Area' }
		]
	},
	{
		id: 'pv-pool',
		name: 'Pool Area',
		imagePath: '/pool-villa-pool.webp',
		hotspots: [
			{ id: 'pv-pool-to-living', position: [-300, 0, 200], targetRoomId: 'pv-living', label: 'Living Area' }
		]
	},

	// Mossbell Garden Suite rooms
	{
		id: 'gs-lounge',
		name: 'Lounge',
		imagePath: '/garden-suite-interior.webp',
		hotspots: [
			{ id: 'gs-lounge-to-dining', position: [250, -30, 300], targetRoomId: 'gs-dining', label: 'Dining Area' }
		]
	},
	{
		id: 'gs-dining',
		name: 'Dining Area',
		imagePath: '/garden-dining360.webp',
		hotspots: [
			{ id: 'gs-dining-to-garden', position: [320, -20, 120], targetRoomId: 'gs-garden', label: 'Garden View' }
		]
	},
	{
		id: 'gs-garden',
		name: 'Garden View',
		imagePath: '/garden-villa-360.webp',
		hotspots: [
			{ id: 'gs-garden-to-dining', position: [-300, -10, -160], targetRoomId: 'gs-dining', label: 'Dining Area' }
		]
	},

	// Penthouse rooms
	{
		id: 'ph-bedroom',
		name: 'Canopy Halo Loft 360 View',
		imagePath: '/penthouse-bedroom.webp',
		hotspots: []
	}
];
