"use client";
import { RotateCwIcon } from "lucide-react";
import { type FC, type KeyboardEvent, useId, useState } from "react";
import Cropper, { type Area, type Point } from "react-easy-crop";
import { getCenterSquare } from "../../helpers/helpers";
import { type AvatarCrop, type AvatarPicture } from "../../types/types";
import { AvatarCropPreview } from "../avatar-crop-preview/avatar-crop-preview";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/libs/components/ui/ui";

const MIN_ZOOM = 1;
const MAX_ZOOM = 3;
const ZOOM_STEP = 0.1;
// How far one arrow key moves the picture, in CSS pixels (Shift: a fifth).
const KEYBOARD_STEP = 10;
// The sizes the app draws an avatar at: the Profile card and the lists.
const PREVIEW_SIZES = [48, 32] as const;
const START_POSITION: Point = { x: 0, y: 0 };

type Properties = {
  picture: AvatarPicture;
  // The crop is being made and sent: the dialog stays and ignores Cancel.
  isSaving: boolean;
  onCancel: () => void;
  onSave: (crop: AvatarCrop) => void;
};

// A zoom kept as it comes: the wheel and a pinch move it by a few hundredths,
// and the cropper places the picture for that exact value.
const clampZoom = (zoom: number): number => {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
};

// One + or − step from a zoom, landing on the slider's 0.1 grid.
const stepZoom = (zoom: number, delta: number): number => {
  const rounded = Math.round((zoom + delta) / ZOOM_STEP) * ZOOM_STEP;

  return clampZoom(Number(rounded.toFixed(2)));
};

const getZoomDelta = (key: string): number => {
  switch (key) {
    case "+":
    case "=": {
      return ZOOM_STEP;
    }
    case "-":
    case "_": {
      return -ZOOM_STEP;
    }
    default: {
      return 0;
    }
  }
};

// "Crop photo" (Settings › Profile › Photo): the chosen picture under a round
// crop area, moved by dragging or the arrow keys (react-easy-crop), zoomed by
// the slider, the wheel, a pinch or + and −, turned by 90° at a time, with a
// live preview at the avatar's sizes. Nothing is sent until "Save photo",
// which hands the square to the caller; Esc, the close button and Cancel
// close with nothing sent.
const AvatarCropDialog: FC<Properties> = ({
  picture,
  isSaving,
  onCancel,
  onSave,
}) => {
  const hintId = useId();
  const zoomId = useId();
  const [position, setPosition] = useState<Point>(START_POSITION);
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [rotation, setRotation] = useState(0);
  const [area, setArea] = useState<AvatarCrop["area"] | null>(null);

  const { width, height } = picture.bitmap;
  const isTurned = rotation % 180 !== 0;
  const crop: AvatarCrop = {
    area:
      area ??
      getCenterSquare(isTurned ? height : width, isTurned ? width : height),
    rotation,
  };

  const reset = (): void => {
    setPosition(START_POSITION);
    setZoom(MIN_ZOOM);
    setRotation(0);
  };

  const zoomByKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const delta = getZoomDelta(event.key);

    if (delta !== 0) {
      event.preventDefault();
      setZoom((current) => stepZoom(current, delta));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isSaving) {
          onCancel();
        }
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Crop photo</DialogTitle>
          <DialogDescription>
            Choose the part of the picture that shows in your round photo.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <div
            className="relative aspect-square w-full overflow-hidden rounded-lg bg-muted"
            onKeyDown={zoomByKey}
          >
            <Cropper
              image={picture.url}
              crop={position}
              zoom={zoom}
              rotation={rotation}
              aspect={1}
              minZoom={MIN_ZOOM}
              maxZoom={MAX_ZOOM}
              cropShape="round"
              showGrid={false}
              keyboardStep={KEYBOARD_STEP}
              onCropChange={setPosition}
              onZoomChange={(next) => {
                setZoom(clampZoom(next));
              }}
              onRotationChange={setRotation}
              onCropAreaChange={(_percentages: Area, pixels: Area) => {
                setArea({ x: pixels.x, y: pixels.y, side: pixels.width });
              }}
              classes={{
                cropAreaClassName:
                  "border-2! border-background! text-background/70! focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              }}
              cropperProps={{
                role: "application",
                "aria-label": "Crop area",
                "aria-describedby": hintId,
              }}
            />
          </div>
          <p id={hintId} className="text-xs text-muted-foreground">
            Drag the photo or use the arrow keys to move it. Scroll, pinch or
            press + and − to zoom.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label htmlFor={zoomId} className="text-sm font-medium">
            Zoom
          </label>
          <input
            id={zoomId}
            type="range"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={ZOOM_STEP}
            value={zoom}
            aria-valuetext={`${String(Math.round(zoom * 100))}%`}
            className="h-4 w-full cursor-pointer accent-primary"
            onChange={(event) => {
              setZoom(clampZoom(Number(event.currentTarget.value)));
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setRotation((current) => (current + 90) % 360);
              }}
            >
              <RotateCwIcon aria-hidden="true" />
              Rotate 90°
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={reset}>
              Reset
            </Button>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">Preview</span>
            {PREVIEW_SIZES.map((size) => (
              <AvatarCropPreview
                key={size}
                url={picture.url}
                width={width}
                height={height}
                crop={crop}
                size={size}
              />
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            aria-disabled={isSaving}
            className="max-md:h-10"
            onClick={() => {
              if (!isSaving) {
                onCancel();
              }
            }}
          >
            Cancel
          </Button>
          <Button
            type="button"
            aria-disabled={isSaving}
            className="max-md:h-10"
            onClick={() => {
              if (!isSaving) {
                onSave(crop);
              }
            }}
          >
            Save photo
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export { AvatarCropDialog };
