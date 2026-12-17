import { NoteI, CheckboxI, NoteImageI, NoteAttachmentI } from '../../interfaces/notes';
import { Component, OnInit, ViewChild, ElementRef, ChangeDetectorRef, Input, HostBinding, HostListener } from '@angular/core';
import { Router } from '@angular/router';

import { bgImages, bgColors } from 'src/app/interfaces/tooltip';
import { SharedService, type WidgetCreateRequest } from 'src/app/services/shared.service';
import { BehaviorSubject, Subscription, Subject } from 'rxjs';
import { debounceTime } from 'rxjs/operators';
import { LabelI } from 'src/app/interfaces/labels';
import { AuthService } from 'src/app/services/auth.service';
import { ShareUserI } from 'src/app/interfaces/users';
import { LinkPreviewData, LocalNotePersistenceError, NotesService } from 'src/app/services/notes.service';
import { PushNotificationService } from 'src/app/services/push-notification.service';
import { ReminderService } from 'src/app/services/reminder.service';
import { ReminderRepeatRule, ReminderRepeatType } from 'src/app/interfaces/reminder';
import { KeeparrPluginsService, type ResolvedLocation } from 'src/app/services/keeparr-plugins.service';
import { LocationSavedPlacesService, type LocationSavedPlace, type LocationTrigger, type SavedPlaceType } from 'src/app/services/location-saved-places.service';
import { NgZone } from '@angular/core';
import { TimepickerUI, type ConfirmEventData } from 'timepicker-ui';
import { isNativePhonePlatform, shouldUseFullscreenNoteEditor } from 'src/app/utils/platform';
import { NoteLockService } from 'src/app/services/note-lock.service';
import { UserPreferencesService } from 'src/app/services/user-preferences.service';
import { ensureTimepickerWheelPlugin } from 'src/app/utils/timepicker-wheel';
import { MAX_BODY_LIST_LEVELS, canIndentBodyList, canOutdentBodyList, listDepth } from 'src/app/utils/body-list';
import { MAX_INDENT_LEVEL, descendantIndexes, normalizeIndentLevel, normalizeIndentLevels } from 'src/app/utils/checkbox-indent';
import { canHideCheckboxes, checkBoxesToBodyHtml, escapeHtml, linesToCheckBoxes, splitBodyIntoLines, splitPastedLines } from 'src/app/utils/checklist-conversion';
import { DrawingHistory } from 'src/app/utils/drawing-history';
import { Disposables } from 'src/app/utils/disposables';
import { ChecklistHistory, mergeChecklistRow, normalizeChecklist, setChecklistIndent, splitChecklistRow, toggleChecklistDone } from 'src/app/utils/checklist-model';
import { decorateLinks, extractUrlsFromHtml, stripEditorChrome } from 'src/app/utils/editor-body';
import { noteBgImagePath, noteColorToHex, noteSurfaceVars } from 'src/app/utils/note-color';
import { hasMeaningfulBody, titleHtml, titleText } from 'src/app/utils/keeparr-html';
import { environment } from 'src/environments/environment';
import { inertDiv } from 'src/app/utils/inert-html';
import { prefersReducedMotion } from 'src/app/utils/motion';
import {
  EditorSessionPersister, EditorSessionTracker, NEW_NOTE_SESSION_KEY, applyEditorDraft, dirtyEditorFields, emptyEditorDraft,
  type EditorDraft, type EditorSessionRecord
} from 'src/app/utils/editor-session';

declare var Snackbar: any;
/** Pastes up to this many lines go through editing commands (undoable); longer ones use the faster Range insertion. */
const LONG_PASTE_LINES = 500
type InputLengthI = { title?: number, body?: number, cb?: number }
type DrawingTool = 'select' | 'pen' | 'marker' | 'highlighter' | 'eraser'
type DrawingPoint = { x: number, y: number }
type DrawingSelection = { x: number, y: number, w: number, h: number }
type PlaceDialogView = 'choose' | 'manage' | 'add' | 'search'
type PlaceListItem = LocationSavedPlace | { id: 'home-prompt' | 'work-prompt'; name: string; address: string; placeType: SavedPlaceType; prompt: true }
@Component({
    selector: 'app-input',
    templateUrl: './input.component.html',
    styleUrls: ['./input.component.scss'],
    standalone: false
})
export class InputComponent implements OnInit {
  @HostBinding('class.mobile-active') get isMobileActive() {
    return this.mobileComposeMode;
  }
  @HostBinding('class.native-phone-layout') get nativePhoneLayout() {
    return isNativePhonePlatform();
  }

  constructor(private cd: ChangeDetectorRef, public Shared: SharedService, public auth: AuthService, private notesService: NotesService, private push: PushNotificationService, private reminderService: ReminderService, public keeparrPlugins: KeeparrPluginsService, private savedPlacesService: LocationSavedPlacesService, private zone: NgZone, private router: Router, public noteLock: NoteLockService, public preferences: UserPreferencesService) { }

  @ViewChild("main") main!: ElementRef<HTMLDivElement>
  //? Placeholder  ----------------------------------------------------
  @ViewChild("notePlaceholder") notePlaceholder!: ElementRef<HTMLDivElement>
  //? note  -----------------------------------------------------
  @ViewChild("noteMain") noteMain!: ElementRef<HTMLDivElement>
  @ViewChild("noteContainer") noteContainer!: ElementRef<HTMLDivElement>
  @ViewChild("noteTitle") noteTitle!: ElementRef<HTMLDivElement>
  @ViewChild("noteBody") noteBody?: ElementRef<HTMLDivElement>
  @ViewChild("notePin") notePin!: ElementRef<HTMLDivElement>
  @ViewChild("imageInput") imageInput!: ElementRef<HTMLInputElement>
  @ViewChild("attachmentInput") attachmentInput!: ElementRef<HTMLInputElement>
  @ViewChild("drawingCanvas") drawingCanvas?: ElementRef<HTMLCanvasElement>
  @ViewChild("drawingWrap") drawingWrap?: ElementRef<HTMLDivElement>
  //? checkbox  -----------------------------------------------------
  @ViewChild("cboxInput") cboxInput!: ElementRef<HTMLDivElement>
  @ViewChild("cboxPh") cboxPh?: ElementRef<HTMLDivElement>
  @ViewChild("moreMenuTtBtn") moreMenuTtBtn?: ElementRef<HTMLDivElement> // needed in the html
  //? -----------------------------------------------------
  @Input() isEditing = false
  @Input() noteToEdit: NoteI = {} as NoteI
  @Input() autoOpenImagePicker = false
  //? -----------------------------------------------------
  checkBoxes: CheckboxI[] = []
  images: NoteImageI[] = []
  attachments: NoteAttachmentI[] = []
  pendingAttachmentFiles: File[] = []
  isUploadingAttachment = false
  readonly attachmentAccept = [
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    '.txt', '.csv', '.md', '.json', '.xml',
    '.zip', '.rar', '.7z', '.gz', '.tar',
    '.odt', '.ods', '.odp'
  ].join(',')
  labels: LabelI[] = []
  private labelsDirty = false
  binderName = ''
  binderMenuError = ''
  isArchived = false
  isTrashed = false
  isCboxCompletedListCollapsed = true
  showTextFormatting = false
  showSelectionFormatting = false
  selectionFormattingStyle: Record<string, string> = {}
  private textHistoryTarget?: HTMLElement
  private editorLifecycleGeneration = 0
  private textSelectionFrame?: number
  /** The mouse button is held down in the text: the selection is still being dragged. */
  private pointerSelecting = false
  private readonly textSelectionChangeHandler = () => this.scheduleSelectionFormattingUpdate()
  private readonly textSelectionRepositionHandler = () => this.scheduleSelectionFormattingUpdate()
  private cboxHistory = new ChecklistHistory()
  private readonly lifecycle = new Disposables()
  private bodyLengthPending = false
  private cboxSuggestionEligibleIds = new Set<number>()
  private cboxSuggestionDraftValues = new Map<number, string>()
  private dismissedCboxSuggestionIds = new Set<number>()
  activeCboxSuggestionRowId?: number
  private cboxSuggestionBlurTimer?: ReturnType<typeof setTimeout>
  isCbox = new BehaviorSubject<boolean>(false)
  inputLength = new BehaviorSubject<InputLengthI>({ title: 0, body: 0, cb: 0 })
  collaboratorUsers: ShareUserI[] = []
  selectedCollaboratorIds: number[] = []
  
  // Reminder State
  showReminderPicker = false
  customPickerOpen = false
  customDate = ''
  customTime = ''
  readonly calendarWeekdays = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
  calendarMonth = this.startOfMonth(new Date())
  customTimePicker: any
  customTimePickerInput?: HTMLInputElement
  pendingReminderDate: Date | null = null
  pendingReminderRepeatRule: ReminderRepeatRule | null = null
  pendingReminderLocation: { locationName: string; latitude: number; longitude: number; radiusMeters: number; timezone: string; locationTrigger: LocationTrigger } | null = null
  reminderRepeatType: ReminderRepeatType = 'none'
  reminderRepeatCustomDays = 2
  reminderMoveToTopOnTrigger = false
  readonly reminderRepeatOptions: Array<{ value: ReminderRepeatType; label: string }> = [
    { value: 'none', label: 'None' },
    { value: 'daily', label: 'Daily' },
    { value: 'weekly', label: 'Weekly' },
    { value: 'monthly', label: 'Monthly' },
    { value: 'custom_days', label: '...' }
  ]
  showReminderTypeDialog = false
  showReminderDateDialog = false
  showReminderLocationDialog = false
  placeDialogView: PlaceDialogView = 'choose'
  locationState: 'idle' | 'resolved' | 'ambiguous' | 'permission' | 'notFound' = 'idle'
  locationPhrase = ''
  resolvedLocation: ResolvedLocation | null = null
  locationMapPreview = ''
  candidates: ResolvedLocation[] = []
  resolving = false
  permissionReason = ''
  showAndroidBackgroundLocationEducation = false
  androidLocationEducationMode: 'foreground' | 'background' = 'background'
  androidBackgroundLocationMessage = ''
  savedPlaces: LocationSavedPlace[] = []
  savedPlacesLoading = false
  savedPlacesError = ''
  savedPlacesSearch = ''
  locationTrigger: LocationTrigger = 'arrive'
  addPlaceName = ''
  addPlaceType: SavedPlaceType = 'other'
  addPlaceRadiusMeters = 100
  addPlaceSaving = false
  swipingPlaceId: number | null = null
  readonly savedPlaceTypes: SavedPlaceType[] = ['home', 'work', 'gym', 'other']
  readonly savedPlaceRadii = [100, 250, 500, 1000]
  currentLocation: { latitude: number; longitude: number } | null = null
  currentLocationLoading = false
  private placeSwipeStartPoint?: { id: number; x: number; y: number }
  private pendingAndroidLocationReminder: { location: ResolvedLocation; trigger: LocationTrigger } | null = null
  private pendingAndroidLocationSearch: { view: PlaceDialogView } | null = null
  private androidBackgroundLocationResumeHandler?: () => void
  private androidBackgroundLocationFocusHandler?: () => void
  private androidBackgroundLocationResumeRunning = false
  collaboratorError = ''
  isSavingCollaborators = false
  labelMenuError = ''
  hasBackgroundImage = false
  /** The canvas changed since its image was last encoded into `images`; a note opened and closed untouched re-encodes nothing. */
  private drawingDirty = false
  /** Stored (light) color and background image of the open note; never read back from the DOM. */
  noteColor = ''
  noteBgImage = ''
  isDrawingNote = false
  isDrawingFullscreen = false
  // Set true when the loaded note has both a body and a checklist (hybrid note,
  // typically from a merge). Latches for the session so the body stays
  // visible even if the user momentarily clears it while editing.
  isHybridNote = false
  drawingTool: DrawingTool = 'pen'
  drawingBackground: 'square' | 'dots' | 'rules' | 'none' = 'rules'
  showDrawingBackgroundMenu = false
  showDrawingMoreMenu = false
  showDrawingEraserMenu = false
  drawingOpenToolMenu?: 'pen' | 'marker' | 'highlighter'
  drawingColors = ['#000000', '#ff4b55', '#ffb52e', '#20bf55', '#26a7df', '#bd10e0', '#8d6e63', '#ffffff', '#b3261e', '#f57c00', '#558b2f', '#0b5c99', '#8e24aa', '#4e342e', '#9eb0b9', '#f5367a', '#ff674d', '#aeea00', '#3454f4', '#6f4df6', '#35d7b7', '#d5e1e5', '#f8b5cf', '#ffc8b8', '#eef4bd', '#a8b7e8', '#d1c4e9', '#b2dfdb']
  drawingSizes = [2, 4, 7, 10, 14, 19, 25]
  drawingToolOptions = {
    pen: { color: '#202124', size: 4 },
    marker: { color: '#ff4b55', size: 7 },
    highlighter: { color: '#fbbc04', size: 19 }
  }
  drawingSelection?: DrawingSelection
  drawingSelectionStyle: Record<string, string> = {}
  readonly drawingHistory = new DrawingHistory()
  private isDrawing = false
  private drawingLastPoint?: DrawingPoint
  private drawingResize?: ResizeObserver
  private drawingSelectionStart?: DrawingPoint
  private movingSelection?: { canvas: HTMLCanvasElement, offset: DrawingPoint, lastRect: DrawingSelection, handle?: string, aspectRatio?: number, fixedPoint?: DrawingPoint }
  draggedInlineImage?: HTMLElement
  draggedInlineObject?: HTMLElement
  draggedCboxId?: number;
  dragReadyCboxId?: number;
  cboxDragOrderChanged = false;
  cboxDragImage?: HTMLElement;
  cboxDragImageOffset = { x: 0, y: 0 };
  private cboxTouchTimer?: ReturnType<typeof setTimeout>;
  private cboxTouchDragging = false;
  private cboxTouchIsDone = false;
  private cboxTouchStartX = 0;
  private cboxTouchStartY = 0;
  private cboxTouchIndentHandled = false;
  private cboxTouchStartIndent = 0;
  private pendingCboxFocusPoint?: { id: number, x: number, y: number };
  private cboxTextTouch?: { id: number, x: number, y: number, moved: boolean, wasFocused: boolean, disabledEditing: boolean };
  private lastCboxTouchToggleAt = 0;
  activePointers: Map<number, { x: number, y: number }> = new Map();
  drawingTransform = { scale: 1, x: 0, y: 0 };
  private isPanning = false;
  private initialPinchDistance?: number;
  private initialPinchScale?: number;
  private initialPinchMidpoint?: DrawingPoint;
  private initialPinchTranslate?: { x: number, y: number };
  activeEditors: any[] = [];
  autoSaveSubject = new Subject<void>();
  autoSaveSubscription?: Subscription;
  coEditSubscription?: Subscription;
  notesListSubscription?: Subscription;
  mobileComposerSubscription?: Subscription;
  widgetCreateSubscription?: Subscription;
  closeMobileComposerSubscription?: Subscription;
  preferencesSubscription?: Subscription;
  private coEditSaveInFlight = false;
  private coEditSaveQueued = false;
  private lastBodyRange?: Range
  private destroyed = false
  private editorPreviewGeneration = 0
  private editorLinkDecorationFrame?: number
  private saveBaselineSnapshot?: string
  /** Content of a save in progress: the list echoes it back before the save completes, and it is not someone else's edit. */
  private inFlightSaveSnapshot?: string
  private ownListNote?: NoteI
  private editorSession?: EditorSessionTracker
  private editorSessionPersister?: EditorSessionPersister
  private editorSessionReady: Promise<void> = Promise.resolve()
  private editorSessionTimer?: ReturnType<typeof setTimeout>
  /** True when the editor's content could not be written to local draft storage. */
  draftStorageFailed = false
  /** True after a save of the note itself failed locally; the editor stays open with its content. */
  noteSaveFailed = false
  mobileComposeMode = false
  mobileNewNoteStarterDismissed = false
  lastEditedTime = ''
  //
  bgColors = bgColors
  // Keep the palette's declaration order in pickers instead of keyvalue's alphabetical sort.
  readonly originalOrder = () => 0
  bgImages = bgImages
  bgImageLabels: Record<string, string> = {
    groceries: 'Groceries',
    tasks: 'Errands',
    movies: 'Movies',
    cafes: 'Cafes',
    romantic: 'Love',
    gym: 'Gym',
    recipes: 'Recipes',
    travel: 'Travel',
    study: 'Study',
    ideas: 'Ideas',
    meetings: 'Meetings',
    budget: 'Budget',
    zNone: 'None'
  }
  moreMenuEls = {
    delete: {
      disabled: true,
    },
    copy: {
      disabled: true,
    },
    checkbox: {
      value: 'Show checkboxes'
    },
  }
  //? placeholder  --------------------------------------------------

  toggleNoteVisibility(condition: boolean) {
    if (condition) {
      this.notePlaceholder.nativeElement.hidden = true; this.noteMain.nativeElement.hidden = false
    } else {
      this.notePlaceholder.nativeElement.hidden = false; this.noteMain.nativeElement.hidden = true
    }
  }

  notePhClick() {
    if (this.noteMain?.nativeElement.hidden) this.editorLifecycleGeneration++
    this.toggleNoteVisibility(true)
    if (this.isCbox.value) this.cboxPh?.nativeElement.focus()
    else this.noteBody?.nativeElement.focus()
    if (!this.isEditing) {
      this.mobileNewNoteStarterDismissed = false
      this.inputLength.next({ title: 0, body: 0, cb: 0 })
      document.addEventListener('mousedown', this.mouseDownEvent)
    }
    this.labels = JSON.parse(JSON.stringify(this.Shared.label.list))
    this.labelsDirty = false
    if (!this.isEditing) this.preselectRouteLabel()
    this.binderName = this.isEditing ? (this.noteToEdit.binder || '') : this.currentRouteBinder()
    if (!this.isEditing) this.beginEditorSession()
    /*
    the correct way is to use `mousedown` because : 
    https://www.javascripttutorial.net/javascript-dom/javascript-mouse-events/
    click & mouseup, wont get the job done.
    when u try to select a text, and you loose the click btn outside `notesContainer`,
    `closeNote()` will be called
    https://prnt.sc/Wu_19wKRAYig
    */
  }

  mouseDownEvent = async (event: Event) => {
    if (this.isEditing) return
    const el = this.main.nativeElement
    const target = event.target as HTMLElement
    
    // Check for open tooltips or pickers
    const isTooltipOpen = !!document.querySelector('[data-is-tooltip-open="true"]')
    const isPickerClick = !!target.closest('.reminder-picker') || 
                          !!target.closest('.tp-ui-modal') || 
                          !!target.closest('.tp-ui-wrapper')
    const isInsideNote = el.contains(target)
    
    // Special check for elements outside app-root (like TimepickerUI modals)
    const appRoot = document.querySelector('app-root')
    const isOutsideApp = appRoot && !appRoot.contains(target)

    // If clicking inside the note, an open tooltip, our pickers, or outside the app (modals), DO NOT close.
    if (isInsideNote || isTooltipOpen || isPickerClick || isOutsideApp) {
      return
    }

    // Otherwise, save and close
    const saved = await this.saveNote()
    if (saved === false) return
    this.closeNote()
  }

  closeNote() {
    this.editorLifecycleGeneration++
    this.endEditorSession()
    this.teardownDrawingResize()
    this.toggleNoteVisibility(false)
    this.mobileComposeMode = false
    this.unlockBodyScroll()
    document.removeEventListener('mousedown', this.mouseDownEvent)
    this.reset()
  }

  openMobileComposer() {
    if (this.isEditing) return
    this.mobileComposeMode = true
    this.lockBodyScroll()
    this.notePhClick()
  }

  private async openWidgetComposer(request: WidgetCreateRequest) {
    if (this.isEditing) return
    try {
      if (!this.noteMain.nativeElement.hidden) {
        const saved = await this.saveNote()
        if (saved === false) return
        if (!this.noteMain.nativeElement.hidden) this.closeNote()
      }

      this.openMobileComposer()
      this.mobileNewNoteStarterDismissed = true
      if (request.type === 'checklist') this.startMobileChecklist()
      else if (request.type === 'drawing') this.startMobileDrawing()
      else requestAnimationFrame(() => this.noteBody?.nativeElement.focus())

      this.cd.detectChanges()
      await new Promise<void>(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
      const openedInRequestedMode = this.mobileComposeMode
        && !this.noteMain.nativeElement.hidden
        && (request.type !== 'checklist' || this.isCbox.value)
        && (request.type !== 'drawing' || this.isDrawingNote)
        && (request.type !== 'plain' || (!this.isCbox.value && !this.isDrawingNote))
      if (openedInRequestedMode) this.Shared.widgetComposerOpened.next(request)
    } catch (error) {
      console.warn('Could not open widget quick-create composer', error)
    }
  }

  mobileBack() {
    const hasTitle = this.noteTitle?.nativeElement.innerHTML.trim().length > 0
    const hasBody = (this.noteBody?.nativeElement.innerHTML.trim().length ?? 0) > 0
    const hasCboxes = this.checkBoxes.length > 0
    const hasImages = this.images.length > 0
    const hasAttachments = this.attachments.length > 0 || this.pendingAttachmentFiles.length > 0

    if (hasTitle || hasBody || hasCboxes || hasImages || hasAttachments || this.isDrawingNote) {
      this.saveNote()
    } else {
      // Empty note — just close without saving
      if (this.isEditing) {
        this.Shared.closeModal.next(true)
      } else {
        this.closeNote()
      }
    }
  }

  /** Keep-style toggle: "Show checkboxes" turns each body line into an item, "Hide checkboxes" turns unchecked items back into text. */
  toggleCbox() {
    if (this.isCbox.value) this.hideCheckboxes()
    else this.showCheckboxes()
  }

  private showCheckboxes() {
    const live = this.noteBody?.nativeElement
    // Convert what would be saved: the editor's own chrome (image delete buttons, link preview cards) is not content.
    const saved = document.createElement('div')
    saved.innerHTML = live ? this.cleanEditorBodyForSave(live.innerHTML) : ''
    const { lines, leftoverHtml } = splitBodyIntoLines(saved)
    this.syncCboxDomIntoModel()
    const added = linesToCheckBoxes(lines, this.checkBoxes)
    this.checkBoxes = [...this.checkBoxes, ...added]
    this.isHybridNote = this.hasMeaningfulBody(leftoverHtml)
    this.isCbox.next(true)
    this.cd.detectChanges()
    this.restoreBodyHtmlAfterTemplateSwap(this.decorateLinksForEditor(leftoverHtml))
    this.updateInputLength({ body: this.cleanEditorBodyForSave(leftoverHtml).length, cb: this.checkBoxes.length })
    this.resetCboxHistory()
    this.queueCoEditAutosave()
    requestAnimationFrame(() => {
      const last = added[added.length - 1]
      const target = last
        ? document.querySelector(`[data-cbox-id="${last.id}"]`) as HTMLDivElement | null
        : this.cboxPh?.nativeElement
      if (!target) return
      target.focus()
      this.placeCaretAtEnd(target)
    })
  }

  private hideCheckboxes() {
    this.syncCboxDomIntoModel()
    if (!canHideCheckboxes(this.checkBoxes)) {
      alert('This list has items the text view cannot show, so its checkboxes cannot be hidden.')
      return
    }
    const checkedCount = this.checkBoxes.filter(item => item.done).length
    if (checkedCount && !confirm(`Hide checkboxes? ${checkedCount} checked ${checkedCount === 1 ? 'item' : 'items'} will be removed.`)) return
    // The kept body goes back through the saved form (no hydrated preview cards or tool buttons) and is decorated afresh.
    const keptBody = this.isHybridNote && this.noteBody ? this.cleanEditorBodyForSave(this.noteBody.nativeElement.innerHTML) : ''
    const html = keptBody + checkBoxesToBodyHtml(this.checkBoxes)
    this.checkBoxes = []
    this.isHybridNote = false
    this.isCbox.next(false)
    this.cd.detectChanges()
    const body = this.noteBody?.nativeElement
    if (body) {
      body.innerHTML = this.decorateLinksForEditor(html)
      this.hydrateEditorLinkPreviews()
      this.hydrateInlineImageButtons()
      body.focus()
      this.placeCaretAtEnd(body)
    }
    this.updateInputLength({ body: this.cleanEditorBodyForSave(html).length, cb: 0 })
    this.resetCboxHistory()
    this.updateCheckboxMenuLabel()
    this.queueCoEditAutosave()
  }

  private placeCaretAtEnd(el: HTMLElement) {
    const selection = window.getSelection()
    if (!selection) return
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
  }

  showMobileNewNoteStarters() {
    const length = this.inputLength.value
    return this.mobileComposeMode
      && !this.isEditing
      && !this.mobileNewNoteStarterDismissed
      && !this.isCbox.value
      && !this.isDrawingNote
      && !(length.title || length.body || length.cb)
      && !this.images.length
      && !this.attachments.length
      && !this.pendingAttachmentFiles.length
  }

  startMobileChecklist() {
    this.mobileNewNoteStarterDismissed = true
    this.toggleCbox()
  }

  startMobileDrawing(event?: Event) {
    this.mobileNewNoteStarterDismissed = true
    this.openDrawingNote(event)
  }

  private dismissMobileNewNoteStarters() {
    if (this.mobileComposeMode && !this.isEditing) this.mobileNewNoteStarterDismissed = true
  }

  hasHybridBody(): boolean {
    return this.isHybridNote;
  }

  /** Inline formatting works in the body and in checklist rows (a drawing note has neither). */
  canFormatText(): boolean {
    return !this.isDrawingNote
  }

  /** H1/H2/Aa and the list buttons are for the body only: disabled while the caret is in a row or the title. */
  blockFormatEnabled(): boolean {
    return !!this.noteBody?.nativeElement && !this.selectionInRow() && !this.selectionInTitle()
  }

  private selectionInRow(): boolean {
    const node = window.getSelection()?.anchorNode
    const element = node ? (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement) : null
    return !!element?.closest('[data-cbox-id]')
  }

  private selectionInTitle(): boolean {
    const node = window.getSelection()?.anchorNode
    return !!node && !!this.noteTitle?.nativeElement?.contains(node)
  }

  private hasMeaningfulBody(value?: string | null) {
    return hasMeaningfulBody(value)
  }

  private updateCheckboxMenuLabel() {
    this.moreMenuEls.checkbox.value = this.isCbox.value ? 'Hide checkboxes' : 'Show checkboxes'
  }

  private restoreBodyHtmlAfterTemplateSwap(html: string) {
    if (!this.noteBody || !html) return
    const body = this.noteBody.nativeElement
    if (!body.innerHTML) {
      body.innerHTML = html
      this.hydrateEditorLinkPreviews()
      this.hydrateInlineImageButtons()
      this.updateInputLength({ body: body.innerHTML.length })
    }
  }

  //? note  -----------------------------------------------------

  /** The create in progress. A repeated outside click or Back during it joins this save instead of adding a second note. */
  private createInFlight?: Promise<boolean | void>
  /** Autosaves of an open note that have not finished. Closing waits for all of them, so updates run one after another. */
  private readonly autosavesInFlight = new Set<Promise<boolean | void>>()

  saveNote(closeAfterSave = true): Promise<boolean | void> {
    if (!this.isEditing) {
      if (this.createInFlight) return this.createInFlight
      const create: Promise<boolean | void> = this.saveNoteNow(closeAfterSave)
      this.createInFlight = create
      const settle = () => { if (this.createInFlight === create) this.createInFlight = undefined }
      create.then(settle, settle)
      return create
    }
    if (!closeAfterSave) {
      const autosave: Promise<boolean | void> = this.saveNoteNow(false)
      this.autosavesInFlight.add(autosave)
      const settle = () => { this.autosavesInFlight.delete(autosave) }
      autosave.then(settle, settle)
      return autosave
    }
    if (!this.autosavesInFlight.size) return this.saveNoteNow(true)
    return this.saveAfterAutosaves()
  }

  private async saveAfterAutosaves(): Promise<boolean | void> {
    // An autosave finishing may queue another one (registered before the first settles): wait until none is left.
    while (this.autosavesInFlight.size) await Promise.all([...this.autosavesInFlight].map(save => save.catch(() => undefined)))
    return this.saveNoteNow(true)
  }

  private async saveNoteNow(closeAfterSave = true): Promise<boolean | void> {
    if (closeAfterSave) this.cboxInput?.nativeElement.blur()
    if (this.isDrawingNote && this.drawingNeedsEncoding()) this.syncDrawingImage()
    if (this.isCbox.value && this.cboxPh?.nativeElement.innerHTML.trim()) {
      this.addCheckBoxFromPlaceholder()
    }
    const checkBoxesForSave = this.currentCheckBoxesForSave(closeAfterSave)
    let noteObj: NoteI = {
      noteTitle: this.editorTitleHtml(),
      noteBody: this.editorBodyHtml(),
      pinned: this.notePin.nativeElement.dataset['pinned'] === "true", // converting string to bool,
      bgColor: noteColorToHex(this.noteColor),
      bgImage: this.noteBgImage,
      checkBoxes: checkBoxesForSave,
      images: this.images.map(image => ({ ...image, dataUrl: this.auth.canonicalImageUrl(image.dataUrl) })),
      isCbox: this.isCbox.value,
      labels: this.labels.filter(label => label.added),
      binder: this.binderName,
      archived: this.isArchived,
      trashed: this.isTrashed
    }
    if (this.isEditing) {
      noteObj.id = this.noteToEdit.id
      noteObj.syncId = this.noteToEdit.syncId
      noteObj.revision = this.noteToEdit.revision
    }
    const hasContent = !!(noteObj.noteTitle.length || noteObj.noteBody && noteObj.noteBody?.length || checkBoxesForSave.length || this.images.length || this.attachments.length || this.pendingAttachmentFiles.length || this.isDrawingNote)
    const pendingCollaboratorIds = [...this.selectedCollaboratorIds]

    if (this.isEditing) {
      const hasPendingReminderSave = !!(this.pendingReminderDate || this.pendingReminderLocation)
      // When labels were untouched, compare all other editor fields before
      // refreshing their latest server value. Closing an unchanged note should
      // not wait on a round trip merely to preserve concurrent label changes.
      if (!this.labelsDirty && !this.pendingAttachmentFiles.length && !hasPendingReminderSave) {
        const comparable = { ...noteObj, labels: this.noteToEdit.labels || [] }
        if (!this.noteChangedForSave(comparable)) {
          if (closeAfterSave) this.endEditorSession()
          if (closeAfterSave) this.Shared.closeModal.next(true)
          return
        }
      }
      noteObj.labels = await this.labelsForSave()
      const noteChanged = this.noteChangedForSave(noteObj)
      if (!noteChanged && !hasPendingReminderSave && !this.pendingAttachmentFiles.length) {
        if (closeAfterSave) this.endEditorSession()
        if (closeAfterSave) this.Shared.closeModal.next(true)
        return
      }
      const sessionGeneration = this.beginEditorSave(noteObj)
      if (!closeAfterSave && this.coEditSaveInFlight) {
        this.coEditSaveQueued = true
        return
      }
      if (!closeAfterSave) {
        this.coEditSaveInFlight = true
        this.inFlightSaveSnapshot = this.noteSaveSnapshot(noteObj)
        try {
          await this.notesService.update(noteObj, this.noteToEdit.id!, this.editBaseForSave())
          this.saveBaselineSnapshot = this.noteSaveSnapshot(noteObj)
          this.labelsDirty = false
          this.editorSaveSucceeded(sessionGeneration)
          this.flushPendingReminderSaves(this.noteToEdit.id!, noteObj)
        } catch (error) {
          this.editorSaveFailed(sessionGeneration, error)
          if (this.auth.isAuthExpiredError(error)) return false
          this.showNoteSaveError(error instanceof LocalNotePersistenceError)
          return false
        } finally {
          this.coEditSaveInFlight = false
          this.inFlightSaveSnapshot = undefined
          if (this.coEditSaveQueued) {
            this.coEditSaveQueued = false
            this.saveNote(false)
          }
        }
      } else {
        this.inFlightSaveSnapshot = this.noteSaveSnapshot(noteObj)
        try {
          await this.notesService.update(noteObj, this.noteToEdit.id!, this.editBaseForSave())
        } catch (error) {
          this.inFlightSaveSnapshot = undefined
          this.editorSaveFailed(sessionGeneration, error)
          if (this.auth.isAuthExpiredError(error)) return false
          this.showNoteSaveError(error instanceof LocalNotePersistenceError)
          return false
        }
        this.inFlightSaveSnapshot = undefined
        this.saveBaselineSnapshot = this.noteSaveSnapshot(noteObj)
        this.labelsDirty = false
        this.editorSaveSucceeded(sessionGeneration)
        this.updateLastEditedTime();
        this.flushPendingReminderSaves(this.noteToEdit.id!, noteObj)
      }
      if (closeAfterSave) {
        this.endEditorSession(true)
        this.Shared.closeModal.next(true)
      }
      return
    }

    if (hasContent) {
        let id: number
        const sessionGeneration = this.beginEditorSave(noteObj)
        try {
          id = await this.Shared.note.db.add(noteObj)
        } catch (error) {
          this.editorSaveFailed(sessionGeneration, error)
          if (this.auth.isAuthExpiredError(error)) return false
          if (error instanceof LocalNotePersistenceError) {
            this.showNoteSaveError(true)
            return false
          }
          throw error
        }
        if (!id || id === -1) {
          this.editorSaveFailed(sessionGeneration, new Error('Note was not created'))
          if (closeAfterSave) this.showNoteSaveError()
          return false
        }
        this.editorSaveSucceeded(sessionGeneration)
        // Once the first snapshot exists, keep the composer attached to that
        // note while collaborators/attachments are processed. Edits typed in
        // the meantime then have a normal existing-note save path.
        const created = this.notesService.notesList$.value?.find(note => note.id === id)
        this.isEditing = true
        this.noteToEdit = { ...noteObj, id, syncId: created?.syncId || noteObj.syncId, revision: created?.revision || noteObj.revision }
        this.saveBaselineSnapshot = this.noteSaveSnapshot(this.noteToEdit)
        await this.applyPendingCollaborators(id, pendingCollaboratorIds)
        if (!(await this.uploadPendingAttachments(id))) {
          const saved = this.notesService.notesList$.value?.find(note => note.id === id)
          this.noteToEdit = { ...this.noteToEdit, syncId: saved?.syncId || this.noteToEdit.syncId, revision: saved?.revision || this.noteToEdit.revision }
          return false
        }
        this.flushPendingReminderSaves(id, noteObj)
        if (this.isArchived) {
          this.Shared.snackBar({ action: 'archived', opposite: 'unarchived' }, { archived: false }, id)
        }
        if (this.isTrashed) {
          this.Shared.snackBar({ action: 'trashed', opposite: 'untrashed' }, { trashed: false }, id)
        }
        if (this.noteSaveSnapshot(this.liveEditorNote()) !== this.saveBaselineSnapshot) {
          return await this.saveNoteNow(true)
        }
        this.closeNote()
    }
  }

  private currentCheckBoxesForSave(updateModel: boolean) {
    const next = this.normalizeCheckBoxes(this.checkBoxes)
    const allCboxElements = this.noteContainer.nativeElement.querySelectorAll('[data-cbox-id]')
    allCboxElements.forEach((el: Element) => {
      const cboxEl = el as HTMLDivElement
      const idAttr = cboxEl.getAttribute('data-cbox-id')
      if (!idAttr) return
      const id = Number(idAttr)
      const cb = next.find(c => c.id === id)
      if (cb) {
        const source = cboxEl.dataset['sourceHtml']
        const rendered = cboxEl.dataset['renderedHtml']
        cb.data = source !== undefined && cboxEl.innerHTML === rendered ? source : cboxEl.innerHTML
      }
    })
    if (updateModel) this.checkBoxes = next
    return next
  }

  private noteChangedForSave(noteObj: NoteI) {
    if (!this.isEditing || !this.noteToEdit?.id) return true
    if (this.pendingAttachmentFiles.length) return true
    const baseline = this.saveBaselineSnapshot ?? this.noteSaveSnapshot(this.noteToEdit)
    return this.noteSaveSnapshot(noteObj) !== baseline
  }

  private flushPendingReminderSaves(noteId: number, noteObj: NoteI) {
    if (!noteId || noteId === -1) return
    const title = this.notePlainText(noteObj.noteTitle)
    const body = this.notePlainText(noteObj.noteBody)

    // Reminder saves are fire-and-forget and only run after the note itself
    // has been persisted, so native clients see a real noteId in the request.
    if (this.pendingReminderDate) {
      const reminderDate = this.pendingReminderDate
      const repeatRule = this.pendingReminderRepeatRule
      this.pendingReminderDate = null
      this.pendingReminderRepeatRule = null
      this.reminderService.create({
        noteId,
        dueAtUtc: reminderDate.toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        repeatRule,
        title,
        body
      }).then(result => {
        if (!result) this.showReminderSaveError()
      }).catch(() => this.showReminderSaveError())
    }

    if (this.pendingReminderLocation) {
      const location = this.pendingReminderLocation
      this.pendingReminderLocation = null
      this.reminderService.create({
        noteId,
        locationName: location.locationName,
        latitude: location.latitude,
        longitude: location.longitude,
        radiusMeters: location.radiusMeters,
        locationTrigger: location.locationTrigger,
        timezone: location.timezone,
        title,
        body
      }).then(result => {
        if (!result) this.showReminderSaveError()
      }).catch(() => this.showReminderSaveError())
    }
  }

  private noteSaveSnapshot(note: NoteI) {
    return JSON.stringify(this.editorDraftFromNote(note))
  }

  private editorDraftFromNote(note: NoteI): EditorDraft {
    return {
      noteTitle: note.noteTitle || '',
      noteBody: this.auth.canonicalImageHtml(note.noteBody || ''),
      pinned: !!note.pinned,
      bgColor: noteColorToHex(note.bgColor || ''),
      bgImage: note.bgImage || '',
      checkBoxes: this.normalizeCheckBoxes(note.checkBoxes || []),
      images: this.normalizeImages(note.images || []),
      isCbox: !!note.isCbox,
      labels: this.normalizeLabels(note.labels || []),
      binder: note.binder || '',
      archived: !!note.archived,
      trashed: !!note.trashed
    }
  }

  //? durable editor session -------------------------------------------------
  // The tracker/persister model lives in utils/editor-session.ts. Drafts are
  // stored apart from the note and its outbox command: they only survive
  // interruptions and are removed once the note is durably saved or closed.

  /**
   * The title as it is stored. A drawing note has no title editor (the element is a hidden stand-in), so its title is the
   * note's own; otherwise the live text, written back unchanged when the user did not change it (contract section 3).
   */
  private editorTitleHtml(): string {
    if (this.isDrawingNote) return this.isEditing ? (this.noteToEdit?.noteTitle || '') : ''
    const element = this.noteTitle?.nativeElement
    if (!element) return this.isEditing ? (this.noteToEdit?.noteTitle || '') : ''
    return titleHtml(titleText(element.innerHTML), this.isEditing ? (this.noteToEdit?.noteTitle || '') : '')
  }

  /** The body as it is stored. Without a live body element (a drawing note) it is the note's own body; a checklist-only note has none. */
  private editorBodyHtml(): string {
    const element = this.noteBody?.nativeElement
    if (element) return element.innerHTML ? this.cleanEditorBodyForSave(element.innerHTML) : ''
    return this.isDrawingNote && this.isEditing ? (this.noteToEdit?.noteBody || '') : ''
  }

  /** What the user sees right now, without the side effects of saveNote(). */
  private liveEditorNote(): NoteI {
    return {
      noteTitle: this.editorTitleHtml(),
      noteBody: this.editorBodyHtml(),
      pinned: this.notePin.nativeElement.dataset['pinned'] === 'true',
      bgColor: noteColorToHex(this.noteColor),
      bgImage: this.noteBgImage,
      checkBoxes: this.currentCheckBoxesForSave(false),
      images: this.images.map(image => ({ ...image, dataUrl: this.auth.canonicalImageUrl(image.dataUrl) })),
      isCbox: this.isCbox.value,
      labels: this.isEditing && !this.labelsDirty ? (this.noteToEdit.labels || []) : this.labels.filter(label => label.added),
      binder: this.binderName,
      archived: this.isArchived,
      trashed: this.isTrashed
    }
  }

  private ensureEditorSession() {
    const sessions = this.notesService.editorSessions()
    if (!sessions) return undefined
    const noteKey = this.isEditing
      ? (this.noteToEdit?.syncId ?? (this.noteToEdit?.id != null ? `id:${this.noteToEdit.id}` : undefined))
      : NEW_NOTE_SESSION_KEY
    if (!noteKey) return undefined
    const current = this.editorSession?.snapshot
    if (current && current.sessionKey === noteKey && current.partition === sessions.partition) return this.editorSession
    this.editorSessionPersister ??= new EditorSessionPersister(sessions.storage, failed => {
      this.draftStorageFailed = failed
      if (!this.destroyed) this.cd.markForCheck()
    })
    this.editorSession = new EditorSessionTracker(sessions.partition, noteKey, this.isEditing ? this.noteToEdit : null, note => this.editorDraftFromNote(note))
    return this.editorSession
  }

  /** Set by any edit; a recovered draft that arrives after it must not overwrite what was typed meanwhile. */
  private userInputSinceOpen = false

  /** Start tracking this editor and restore edits left behind by an interrupted session. */
  private beginEditorSession() {
    this.userInputSinceOpen = false
    const tracker = this.ensureEditorSession()
    const sessions = this.notesService.editorSessions()
    if (!tracker || !sessions) return
    this.editorSessionReady = (async () => {
      const record = await sessions.load(tracker.snapshot.sessionKey).catch(() => undefined)
      if (!record?.dirtyFields.length || tracker.generation > 0 || this.destroyed || this.editorSession !== tracker) return
      this.restoreEditorSession(tracker, record)
    })()
  }

  private restoreEditorSession(tracker: EditorSessionTracker, record: EditorSessionRecord) {
    // Fields the user already touched since the editor opened keep what was typed; only the rest is restored.
    let touched: Partial<EditorDraft> = {}
    if (this.userInputSinceOpen) {
      const live = this.editorDraftFromNote(this.liveEditorNote())
      const fields = dirtyEditorFields(tracker.snapshot.base, live)
      touched = Object.fromEntries(fields.map(field => [field, live[field]])) as Partial<EditorDraft>
      record = { ...record, dirtyFields: record.dirtyFields.filter(field => !fields.includes(field)) }
      if (!record.dirtyFields.length) return
    }
    if (this.isEditing) {
      // Only the fields the user had changed are laid over the note as it is now.
      this.loadNoteIntoEditor(applyEditorDraft({ ...this.noteToEdit, ...touched } as NoteI, record))
      this.saveBaselineSnapshot = this.noteSaveSnapshot(this.noteToEdit)
    } else {
      this.loadNoteIntoEditor(applyEditorDraft({ ...emptyEditorDraft(), ...touched } as NoteI, record))
      this.mobileNewNoteStarterDismissed = true
    }
    if (record.dirtyFields.includes('labels')) this.labelsDirty = true
    tracker.adopt(record)
    this.editorSessionPersister?.put(tracker.snapshot)
    try { Snackbar.show({ pos: 'bottom-left', text: 'Restored unsaved changes', duration: 3500 }) } catch {}
  }

  private queueEditorSessionCapture() {
    if (this.destroyed || !this.editorSession && !this.notesService.editorSessions()) return
    if (this.editorSessionTimer) clearTimeout(this.editorSessionTimer)
    this.editorSessionTimer = setTimeout(() => {
      this.editorSessionTimer = undefined
      void this.captureEditorSession()
    }, 400)
  }

  private captureEditorSession() {
    if (!this.editorSession) return Promise.resolve()
    let draft: EditorDraft
    try {
      draft = this.editorDraftFromNote(this.liveEditorNote())
    } catch {
      return Promise.resolve()
    }
    return this.storeEditorDraft(draft)
  }

  private async storeEditorDraft(draft: EditorDraft) {
    await this.editorSessionReady
    const record = this.editorSession?.capture(draft)
    if (record) await this.writeEditorSession(record)
  }

  private writeEditorSession(record: EditorSessionRecord) {
    const persister = this.editorSessionPersister
    if (!persister) return Promise.resolve()
    return record.dirtyFields.length ? persister.put(record) : persister.delete(record.key)
  }

  /** Persist the draft now: used when the page is hidden, unloaded, or the editor is destroyed. */
  private flushEditorSession() {
    if (this.editorSessionTimer) {
      clearTimeout(this.editorSessionTimer)
      this.editorSessionTimer = undefined
    }
    if (!this.editorSession) return Promise.resolve()
    try {
      if (this.isDrawingNote && this.drawingNeedsEncoding()) this.syncDrawingImage()
    } catch {}
    return this.captureEditorSession().then(() => this.editorSessionPersister?.flush())
  }

  private readonly editorLifecycleFlush = () => {
    if (document.visibilityState === 'hidden') void this.flushEditorSession()
  }
  private readonly editorPageHideFlush = () => { void this.flushEditorSession() }

  private beginEditorSave(noteObj: NoteI) {
    const tracker = this.ensureEditorSession()
    if (!tracker) return -1
    const record = tracker.capture(this.editorDraftFromNote(noteObj))
    // The draft is written before the save so an interruption mid-save cannot lose it.
    if (record) void this.writeEditorSession(record)
    return tracker.beginSave()
  }

  private editorSaveSucceeded(generation: number) {
    this.noteSaveFailed = false
    if (generation < 0 || !this.editorSession) return
    const record = this.editorSession.saveSucceeded(generation)
    void this.writeEditorSession(record)
  }

  private editorSaveFailed(generation: number, error: unknown) {
    this.noteSaveFailed = true
    if (generation < 0 || !this.editorSession) return
    const message = error instanceof Error ? error.message : String(error)
    void this.writeEditorSession(this.editorSession.saveFailed(generation, message))
  }

  /** The note is saved (or deliberately closed): drop the draft unless newer unsaved edits remain. */
  private endEditorSession(keepUnsavedEdits = false) {
    if (this.editorSessionTimer) {
      clearTimeout(this.editorSessionTimer)
      this.editorSessionTimer = undefined
    }
    const tracker = this.editorSession
    this.editorSession = undefined
    this.noteSaveFailed = false
    if (!tracker || (keepUnsavedEdits && tracker.hasUnsavedChanges)) return
    void this.editorSessionPersister?.delete(tracker.snapshot.key)
  }

  get editorSaveStateLabel() {
    if (this.draftStorageFailed) return "Can't keep a recovery copy on this device. Keep this editor open."
    if (this.noteSaveFailed) return 'Not saved yet. Your changes are still here.'
    const state = this.editorSession?.snapshot.localState
    if (state === 'saving') return 'Saving…'
    if (state === 'dirty') return 'Unsaved changes'
    return ''
  }

  private normalizeImages(images: any[] = []) {
    return images.map(image => ({
      id: image.id,
      dataUrl: this.auth.canonicalImageUrl(image.dataUrl || ''),
      name: image.name || '',
      placement: image.placement || 'bottom'
    }))
  }

  private normalizeLabels(labels: any[] = []) {
    return labels
      .filter(label => label.added === true)
      .map(label => ({ id: label.id, name: label.name, added: true }))
  }

  private async labelsForSave() {
    const selectedLabels = this.labels.filter(label => label.added)
    if (!this.isEditing || !this.noteToEdit?.id || this.labelsDirty) return selectedLabels

    try {
      // The locally stored copy is kept current by sync; waiting on a server round trip here would put network latency
      // (or a timeout) on the save/close path. Fetch only when this device has no copy of the note.
      const cached = await this.notesService.cachedLabels(this.noteToEdit.id)
      if (cached) return this.normalizeLabels(cached)
      const fresh = await this.notesService.get(this.noteToEdit.id, { merge: false })
      return this.normalizeLabels(fresh?.labels || [])
    } catch {
      return this.normalizeLabels(this.noteToEdit.labels || selectedLabels)
    }
  }

  private normalizeCheckBoxes(checkBoxes: CheckboxI[] = []) {
    return normalizeChecklist(checkBoxes)
  }

  /** A row whose data is not a string (a future client's structured item) is shown with a label and never edited. */
  isStructuredRow(cb: CheckboxI) {
    return typeof cb.data !== 'string'
  }

  checkboxIndentLevel(cb?: CheckboxI) {
    return this.normalizedCboxIndentLevel(cb?.indentLevel)
  }

  checkboxIndentPx(cb?: CheckboxI) {
    return this.checkboxIndentLevel(cb) * 32
  }

  checklistRowsForSection(isDone: boolean) {
    const rows = this.preferences.value.moveCompletedChecklistItemsToBottom
      ? this.checkBoxes.filter(cb => cb.done === isDone)
      : (isDone ? [] : this.checkBoxes)
    return normalizeIndentLevels(rows)
  }

  completedChecklistCount() {
    return this.checkBoxes.filter(cb => cb.done).length
  }

  toggleCompletedChecklistCollapse() {
    this.isCboxCompletedListCollapsed = !this.isCboxCompletedListCollapsed
    this.saveCompletedChecklistCollapseState()
    if (this.isEditing && this.noteToEdit.id) {
      this.noteToEdit.completedChecklistCollapsed = this.isCboxCompletedListCollapsed
      this.notesService.updateViewState(this.noteToEdit.id, {
        completedChecklistCollapsed: this.isCboxCompletedListCollapsed
      }).catch(console.error)
    }
  }

  private completedChecklistCollapseStorageKey(note: NoteI = this.noteToEdit) {
    const userId = this.auth.currentUser?.id || 'anon'
    const server = environment.apiUrl || location.origin
    const noteKey = note?.syncId || note?.id
    return noteKey ? `keeparr_completed_checklist_collapsed:${server}:${userId}:${noteKey}` : ''
  }

  private loadCompletedChecklistCollapseState(note: NoteI) {
    if (typeof note.completedChecklistCollapsed === 'boolean') {
      this.isCboxCompletedListCollapsed = note.completedChecklistCollapsed
      this.saveCompletedChecklistCollapseState()
      return
    }
    const key = this.completedChecklistCollapseStorageKey(note)
    if (!key) {
      this.isCboxCompletedListCollapsed = true
      return
    }
    try {
      const saved = localStorage.getItem(key)
      this.isCboxCompletedListCollapsed = saved === null ? true : saved === '1'
    } catch {
      this.isCboxCompletedListCollapsed = true
    }
  }

  private saveCompletedChecklistCollapseState() {
    const key = this.completedChecklistCollapseStorageKey()
    if (!key) return
    try {
      localStorage.setItem(key, this.isCboxCompletedListCollapsed ? '1' : '0')
    } catch {}
  }

  private cboxSectionMatches(cb: CheckboxI, isDone: boolean) {
    return !this.preferences.value.moveCompletedChecklistItemsToBottom || cb.done === isDone
  }

  private normalizedCboxIndentLevel(value: unknown) {
    return normalizeIndentLevel(value)
  }

  private adjustCboxIndentLevel(id: number, step: number, options: { commit?: boolean } = {}) {
    this.syncCboxDomIntoModel()
    const cb = this.checkBoxes.find(item => item.id === id)
    if (!cb) return false
    return this.setCboxIndentLevel(id, this.checkboxIndentLevel(cb) + step, options)
  }

  private setCboxIndentLevel(id: number, indentLevel: number, options: { commit?: boolean } = {}) {
    this.syncCboxDomIntoModel()
    // Nested rows keep their relative depth when their parent moves.
    const next = setChecklistIndent(this.checkBoxes, id, indentLevel)
    if (!next) return false
    this.checkBoxes = next
    this.noteToEdit.checkBoxes = this.checkBoxes
    this.cd.detectChanges()

    if (options.commit !== false) {
      this.pushCboxHistorySnapshot()
      this.queueCoEditAutosave()
    }
    return true
  }

  private childIndexesForParent(index: number) {
    return descendantIndexes(this.checkBoxes, index)
  }

  private toggleCboxDoneWithChildren(id: number) {
    this.syncCboxDomIntoModel()
    const next = toggleChecklistDone(this.checkBoxes, id)
    if (!next) return false
    this.checkBoxes = next
    return true
  }

  private applyCboxIndentFromTouch(rawDx: number, rawDy: number) {
    if (this.draggedCboxId === undefined) return false
    const absDx = Math.abs(rawDx)
    const absDy = Math.abs(rawDy)
    const indentWidth = 32
    const activationDistance = 24

    if (!this.cboxTouchIndentHandled) {
      if (absDx < activationDistance || absDx < absDy * 1.15) return false
      this.cboxTouchIndentHandled = true
    }

    const levelDelta = absDx < activationDistance
      ? 0
      : Math.min(Math.round(absDx / indentWidth), MAX_INDENT_LEVEL)
    const targetIndent = this.cboxTouchStartIndent + (rawDx < 0 ? -levelDelta : levelDelta)
    const changed = this.setCboxIndentLevel(this.draggedCboxId, targetIndent, { commit: false })
    if (changed) {
      this.cboxDragOrderChanged = true
      try { (navigator as any).vibrate?.(8) } catch {}
    }
    return true
  }

  private resetCboxHistory() {
    this.cboxHistory.reset(this.checkBoxes)
  }

  private syncCboxDomIntoModel() {
    this.checkBoxes = this.currentCheckBoxesForSave(false)
  }

  private pushCboxHistorySnapshot() {
    // Structural handlers sync the DOM before editing. Once the model changes,
    // reading the DOM here would capture the previous render and lose the edit.
    this.cboxHistory.push(this.normalizeCheckBoxes(this.checkBoxes))
  }

  private shouldUseCboxHistory(command: 'undo' | 'redo') {
    return this.isCbox.value && this.cboxHistory.shouldHandle(command)
  }

  private stepCboxHistory(command: 'undo' | 'redo') {
    const items = this.cboxHistory.step(command)
    if (!items) return
    this.checkBoxes = items
    this.noteToEdit.checkBoxes = this.checkBoxes
    this.inputLength.next({ ...this.inputLength.value, cb: this.checkBoxes.length })
    this.cd.detectChanges()
    this.queueCoEditAutosave()
  }

  hasCheckedCboxItems() {
    return this.isCbox.value && this.checkBoxes.some(cb => cb.done)
  }

  uncheckAllCboxItems(tooltipEl?: HTMLDivElement) {
    this.syncCboxDomIntoModel()
    if (!this.checkBoxes.some(cb => cb.done)) {
      if (tooltipEl) this.Shared.closeTooltip(tooltipEl)
      return
    }
    this.checkBoxes = this.checkBoxes.map(cb => cb.done ? { ...cb, done: false } : cb)
    this.noteToEdit.checkBoxes = this.checkBoxes
    this.pushCboxHistorySnapshot()
    this.cd.detectChanges()
    this.queueCoEditAutosave()
    if (tooltipEl) this.Shared.closeTooltip(tooltipEl)
  }

  deleteAllCompletedCboxItems(tooltipEl?: HTMLDivElement) {
    this.syncCboxDomIntoModel()
    const completedCount = this.checkBoxes.filter(cb => cb.done).length
    if (tooltipEl) this.Shared.closeTooltip(tooltipEl)
    if (!completedCount) return

    const itemLabel = completedCount === 1 ? 'item' : 'items'
    if (!confirm(`Delete ${completedCount} completed ${itemLabel}?`)) return

    this.checkBoxes = normalizeIndentLevels(this.checkBoxes.filter(cb => !cb.done))
    this.noteToEdit.checkBoxes = this.checkBoxes
    this.inputLength.next({ ...this.inputLength.value, cb: this.checkBoxes.length })
    this.pushCboxHistorySnapshot()
    this.cd.detectChanges()
    this.queueCoEditAutosave()
  }

  private notePlainText(value?: string | null) {
    const div = inertDiv(value || '')
    return (div.textContent || div.innerText || '').replace(/\s+/g, ' ').trim()
  }

  reset() {
    this.isEditing = false
    this.noteToEdit = {} as NoteI
    this.noteTitle.nativeElement.innerHTML = ''
    if (this.noteBody) this.noteBody.nativeElement.innerHTML = ''
    this.notePin.nativeElement.dataset['pinned'] = 'false'
    this.noteColor = ''
    this.noteBgImage = ''
    this.applyNoteSurface()
    this.drawingDirty = false
    //
    this.checkBoxes = []
    this.cboxSuggestionEligibleIds.clear()
    this.cboxSuggestionDraftValues.clear()
    this.dismissedCboxSuggestionIds.clear()
    this.activeCboxSuggestionRowId = undefined
    this.resetCboxHistory()
    this.images = []
    this.attachments = []
    this.pendingAttachmentFiles = []
    this.isUploadingAttachment = false
    this.isDrawingNote = false
    this.mobileNewNoteStarterDismissed = false
    this.isDrawingFullscreen = false
    this.isHybridNote = false
    this.showTextFormatting = false
    this.showDrawingBackgroundMenu = false
    this.showDrawingMoreMenu = false
    this.showDrawingEraserMenu = false
    this.drawingOpenToolMenu = undefined
    this.clearDrawingSelection()
    this.drawingHistory.reset()
    this.isCbox.next(false)
    this.isArchived = false
    this.isTrashed = false
    this.isCboxCompletedListCollapsed = true
    this.isPanning = false
    this.drawingTransform = { scale: 1, x: 0, y: 0 }
    this.activePointers.clear()
    this.inputLength.next({ title: 0, body: 0, cb: 0 })
    this.collaboratorUsers = []
    this.selectedCollaboratorIds = []
    this.collaboratorError = ''
    this.isSavingCollaborators = false
  }


  async pasteEvent(event: ClipboardEvent) {
    const imageFiles = this.clipboardImageFiles(event)
    if (imageFiles.length) {
      event.preventDefault()
      if (this.noteMain.nativeElement.hidden) this.notePhClick()
      this.rememberBodySelection()
      await this.addImageFiles(imageFiles)
      return
    }

    // to remove text styling -> before : https://prnt.sc/a7M5g-kbofba, after : https://prnt.sc/D7KEV6rdlm_7
    event.preventDefault()
    let text = event.clipboardData?.getData('text/plain');
    let target = event.currentTarget as HTMLDivElement
    // The title is one line of plain text.
    if (this.noteTitle?.nativeElement === target && text) text = text.replace(/\s*[\r\n]+\s*/g, ' ')
    this.insertPlainTextAtCursor(target, text || '')
    if (text) this.dismissMobileNewNoteStarters()
    if (this.noteBody?.nativeElement === target) {
      this.queueEditorLinkDecoration()
    } else if (this.noteTitle?.nativeElement === target) {
      this.onNoteTitleInput()
    }
    // document.execCommand('insertText', false, text)
    // ! TODO, when u paste, yji fel <br> => so ywali maybanch
  }

  private insertPlainTextAtCursor(target: HTMLElement, text: string) {
    target.focus()
    const selection = window.getSelection()
    let range: Range
    if (selection?.rangeCount && target.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      range = selection.getRangeAt(0)
      const common = range.commonAncestorContainer
      const commonEl = common.nodeType === Node.ELEMENT_NODE ? common as Element : common.parentElement
      const previewSlot = commonEl?.closest('.editor-link-preview-slot')
      if (previewSlot) {
        range = document.createRange()
        range.setStartAfter(previewSlot)
        range.collapse(true)
        selection.removeAllRanges()
        selection.addRange(range)
      }
    } else {
      range = document.createRange()
      range.selectNodeContents(target)
      range.collapse(false)
      selection?.removeAllRanges()
      selection?.addRange(range)
    }

    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    // Inside a bullet every pasted line becomes its own bullet instead of a soft line break within one. A blank line is
    // skipped there: as with Enter on an empty bullet it would end the list and put the rest of the paste outside it.
    const startElement = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer as Element : range.startContainer.parentElement
    const listItem = startElement?.closest('li')
    if (listItem && target.contains(listItem)) {
      lines.filter(line => line !== '').forEach((line, index) => {
        if (index > 0) document.execCommand('insertParagraph')
        document.execCommand('insertText', false, line)
      })
      return
    }
    // Commands keep the caret where text goes and make the paste one undo step (Ctrl+Z); very long pastes use the
    // Range path, which does not make the browser lay out every line while it inserts.
    if (lines.length <= LONG_PASTE_LINES && this.insertLinesWithCommands(lines)) return
    range.deleteContents()
    const fragment = document.createDocumentFragment()
    let lastNode: Node | null = null
    lines.forEach((line, index) => {
      if (index > 0) {
        lastNode = document.createElement('br')
        fragment.append(lastNode)
      }
      if (line) {
        lastNode = document.createTextNode(line)
        fragment.append(lastNode)
      }
    })
    range.insertNode(fragment)
    if (!lastNode) return
    range = document.createRange()
    range.setStartAfter(lastNode)
    range.collapse(true)
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  /** Inserts lines with editing commands; false when the browser refused the first one (nothing was inserted yet). */
  private insertLinesWithCommands(lines: string[]) {
    let performed = false
    const run = (command: string, value?: string) => {
      const done = document.execCommand(command, false, value)
      performed ||= done
      return done || performed
    }
    for (const [index, line] of lines.entries()) {
      if (index > 0 && !run('insertLineBreak')) return false
      if (line && !run('insertText', line)) return false
    }
    return true
  }

  private clipboardImageFiles(event: ClipboardEvent): File[] {
    const items = Array.from(event.clipboardData?.items || [])
    const files = items
      .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile())
      .filter((file): file is File => !!file)
    if (files.length) return files
    return Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'))
  }

  @HostListener('document:selectionchange')
  onDocumentSelectionChange() {
    this.rememberBodySelection()
  }

  rememberBodySelection() {
    const body = this.noteBody?.nativeElement
    const selection = window.getSelection()
    if (!body || !selection?.rangeCount) return
    const range = selection.getRangeAt(0)
    if (body.contains(range.commonAncestorContainer)) {
      this.lastBodyRange = range.cloneRange()
    }
  }

  openImagePicker(event?: Event) {
    event?.preventDefault()
    event?.stopPropagation()
    if (this.noteMain.nativeElement.hidden) this.notePhClick()
    this.rememberBodySelection()
    this.imageInput.nativeElement.click()
  }

  async imageInputChange(event: Event) {
    const input = event.target as HTMLInputElement
    await this.addImageFiles(input.files)
    input.value = ''
  }

  async dropImages(event: DragEvent) {
    if (this.draggedInlineObject) {
      event.preventDefault()
      event.stopPropagation()
      this.moveInlineObjectToDrop(event)
      return
    }
    if (!event.dataTransfer?.files?.length) return
    event.preventDefault()
    event.stopPropagation()
    if (this.noteMain.nativeElement.hidden) this.notePhClick()
    await this.addImageFiles(event.dataTransfer.files, event)
  }

  /**
   * Dropped text or html is inserted as plain text at the drop point, like a paste (title and rows are one line). Files and
   * moved inline images keep going to `dropImages` on the editor.
   */
  onTextDrop(event: DragEvent) {
    const transfer = event.dataTransfer
    if (!transfer || this.draggedInlineObject || transfer.files?.length) return
    const types = Array.from(transfer.types || [])
    if (!types.includes('text/plain') && !types.includes('text/html')) return
    const target = event.currentTarget as HTMLElement
    event.preventDefault()
    event.stopPropagation()
    let text = transfer.getData('text/plain')
    if (!text && transfer.getData('text/html')) text = titleText(transfer.getData('text/html'))
    if (!text) return

    const documentWithCaret = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node, offset: number } | null
    }
    let drop = documentWithCaret.caretRangeFromPoint?.(event.clientX, event.clientY) ?? null
    const position = !drop ? documentWithCaret.caretPositionFromPoint?.(event.clientX, event.clientY) : null
    if (!drop && position) {
      drop = document.createRange()
      drop.setStart(position.offsetNode, position.offset)
    }
    const selection = window.getSelection()
    // Text dragged within a field moves: the dragged selection goes first (the live drop range follows the change).
    if (selection?.rangeCount && !selection.isCollapsed && target.contains(selection.anchorNode) && transfer.dropEffect !== 'copy') {
      selection.deleteFromDocument()
    }
    target.focus()
    if (drop && target.contains(drop.commonAncestorContainer)) {
      drop.collapse(true)
      selection?.removeAllRanges()
      selection?.addRange(drop)
    }
    this.insertTextIntoEditable(target, text)
  }

  /** Plain text into the editable the user acted on: body (lines), title or row (one line), or the empty "List item" row. */
  private insertTextIntoEditable(target: HTMLElement, text: string) {
    if (this.noteBody?.nativeElement === target) {
      this.insertPlainTextAtCursor(target, text)
      this.queueEditorLinkDecoration()
      return
    }
    if (this.cboxPh?.nativeElement === target) {
      const lines = splitPastedLines(text)
      if (!lines.length) return
      this.cboxPh.nativeElement.replaceChildren()
      this.addCheckBoxes(lines.map(escapeHtml))
      this.cd.detectChanges()
      this.focusLastCboxInput()
      return
    }
    document.execCommand('insertText', false, text.replace(/\s*[\r\n]+\s*/g, ' '))
    if (this.noteTitle?.nativeElement === target) {
      this.onNoteTitleInput()
    } else {
      const id = Number(target.dataset['cboxId'])
      if (Number.isFinite(id)) this.onCboxInput(id, target as HTMLDivElement)
    }
  }

  dragOverImages(event: DragEvent) {
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = this.draggedInlineObject ? 'move' : 'copy'
  }

  dragInlineImage(event: DragEvent) {
    const target = event.target as HTMLElement
    const inlineObject = target.closest('.inline-note-image-wrap, .editor-link-preview-slot') as HTMLElement | null
    if (!inlineObject) return
    this.draggedInlineImage = inlineObject.classList.contains('inline-note-image-wrap') ? inlineObject : undefined
    this.draggedInlineObject = inlineObject
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', inlineObject.classList.contains('editor-link-preview-slot') ? 'move-note-link-preview' : 'move-note-image')
    }
  }

  dragEndInlineImage() {
    this.draggedInlineImage = undefined
    this.draggedInlineObject = undefined
  }

  async addImageFiles(fileList: FileList | File[] | null, event?: DragEvent) {
    if (!fileList?.length) return
    const files = Array.from(fileList).filter(file => file.type.startsWith('image/'))
    if (!files.length) return
    // A checklist keeps its items: the image goes into a body shown above them (the note becomes hybrid).
    let editorBodyAtStart = this.noteBody?.nativeElement
    const editorSessionAtStart = this.editorSession
    const lifecycleAtStart = this.editorLifecycleGeneration
    if (this.isCbox.value && !this.isHybridNote) {
      this.isHybridNote = true
      this.cd.detectChanges()
      editorBodyAtStart = this.noteBody?.nativeElement
    }
    if (event) this.placeCaretFromDrop(event)
    let uploads: PromiseSettledResult<NoteImageI>[]
    try {
      uploads = await Promise.allSettled(files.map(file => this.fileToImage(file, 'bottom')))
    } catch (error) {
      this.showAttachmentMessage('Could not upload the selected image.')
      return
    }
    const imageData = uploads.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    if (uploads.some(result => result.status === 'rejected')) this.showAttachmentMessage('Some images could not be uploaded.')
    // Uploads may finish after this composer was closed or a different note
    // was opened. Never append their result to whichever editor is current.
    if (this.destroyed || lifecycleAtStart !== this.editorLifecycleGeneration || !editorBodyAtStart || this.noteBody?.nativeElement !== editorBodyAtStart ||
        editorSessionAtStart && this.editorSession !== editorSessionAtStart) return
    imageData.forEach(image => this.insertInlineImage(image))
    this.updateInputLength({ body: this.noteBody?.nativeElement.innerHTML.length || 0 })
    if (this.isEditing) await this.saveNote(false)
    this.queueCoEditAutosave()
  }

  fileToImage(file: File, placement: NoteImageI['placement']): Promise<NoteImageI> {
    return this.Shared.note.db.uploadImage(file).then(uploaded => ({
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      dataUrl: this.auth.authenticatedImageUrl(uploaded.url),
      name: uploaded.name || file.name,
      placement
    }))
  }

  openAttachmentPicker(event?: Event) {
    event?.preventDefault()
    event?.stopPropagation()
    if (this.noteMain.nativeElement.hidden) this.notePhClick()
    this.attachmentInput.nativeElement.click()
  }

  async attachmentInputChange(event: Event) {
    const input = event.target as HTMLInputElement
    await this.addAttachmentFiles(input.files)
    input.value = ''
  }

  async addAttachmentFiles(fileList: FileList | null) {
    if (!fileList?.length) return
    const files = Array.from(fileList).filter(file => this.isAllowedAttachment(file))
    if (!files.length) {
      this.showAttachmentMessage('That file type is not supported.')
      return
    }
    const oversized = files.find(file => file.size > 25 * 1024 * 1024)
    if (oversized) {
      this.showAttachmentMessage('Attachments must be 25 MB or smaller.')
      return
    }

    if (!this.isEditing || !this.noteToEdit.id) {
      const existingKeys = new Set(this.pendingAttachmentFiles.map(file => `${file.name}:${file.size}:${file.lastModified}`))
      this.pendingAttachmentFiles = [
        ...this.pendingAttachmentFiles,
        ...files.filter(file => !existingKeys.has(`${file.name}:${file.size}:${file.lastModified}`))
      ]
      return
    }

    this.isUploadingAttachment = true
    try {
      for (const file of files) {
        const attachment = await this.Shared.note.db.uploadAttachment(this.noteToEdit.id, file)
        this.attachments = [attachment, ...this.attachments]
      }
      await this.notesService.load()
    } catch (error: any) {
      this.showAttachmentMessage(error?.error?.error || 'Could not attach that file.')
    } finally {
      this.isUploadingAttachment = false
    }
  }

  private async uploadPendingAttachments(noteId: number) {
    if (!this.pendingAttachmentFiles.length || !noteId || noteId === -1) return true
    this.isUploadingAttachment = true
    try {
      for (const file of this.pendingAttachmentFiles) {
        await this.Shared.note.db.uploadAttachment(noteId, file)
      }
      this.pendingAttachmentFiles = []
      await this.notesService.load()
      return true
    } catch (error: any) {
      if (error instanceof LocalNotePersistenceError) {
        this.showAttachmentMessage("Attachment couldn't be saved on this device. The note remains open; try again.")
        return false
      }
      this.showAttachmentMessage(error?.error?.error || 'The note was saved, but an attachment could not be uploaded.')
      return false
    } finally {
      this.isUploadingAttachment = false
    }
  }

  removePendingAttachment(file: File, event?: Event) {
    event?.preventDefault()
    event?.stopPropagation()
    this.pendingAttachmentFiles = this.pendingAttachmentFiles.filter(item => item !== file)
  }

  async deleteAttachment(attachment: NoteAttachmentI, event?: Event) {
    event?.preventDefault()
    event?.stopPropagation()
    if (!this.noteToEdit.id) return
    try {
      await this.Shared.note.db.deleteAttachment(this.noteToEdit.id, attachment.id)
      this.attachments = this.attachments.filter(item => item.id !== attachment.id)
      await this.notesService.load()
    } catch (error: any) {
      this.showAttachmentMessage(error?.error?.error || 'Could not delete attachment.')
    }
  }

  async downloadAttachment(attachment: NoteAttachmentI, event?: Event) {
    event?.preventDefault()
    event?.stopPropagation()
    try {
      await this.notesService.downloadAttachment(attachment)
    } catch (error: any) {
      this.showAttachmentMessage(error?.error?.error || 'Could not download attachment.')
    }
  }

  async downloadImage(src: string, filename: string | undefined, event: Event) {
    if (!this.notesService.canUseNativeDownloads()) return
    event.preventDefault()
    event.stopPropagation()
    try {
      await this.notesService.downloadImage(src, filename)
    } catch (error: any) {
      this.showAttachmentMessage(error?.error?.error || 'Could not download image.')
    }
  }

  async downloadInlineImage(event: Event) {
    const target = event.target
    if (!(target instanceof HTMLImageElement) || !this.notesService.canUseNativeDownloads()) return
    await this.downloadImage(target.getAttribute('src') || target.src, target.getAttribute('alt') || 'keeparr-image', event)
  }

  attachmentIcon(attachment: Pick<NoteAttachmentI, 'mimeType' | 'originalName'> | File) {
    const name = 'name' in attachment ? attachment.name : attachment.originalName
    const mime = 'type' in attachment ? attachment.type : attachment.mimeType
    const ext = name.split('.').pop()?.toLowerCase() || ''
    if (mime.startsWith('image/')) return 'image'
    if (mime.includes('pdf')) return 'picture_as_pdf'
    if (['txt', 'md', 'csv', 'json', 'xml'].includes(ext)) return 'description'
    if (['zip', 'rar', '7z', 'gz', 'tar'].includes(ext)) return 'folder_zip'
    if (['xls', 'xlsx', 'ods'].includes(ext)) return 'table_chart'
    if (['ppt', 'pptx', 'odp'].includes(ext)) return 'slideshow'
    return 'draft'
  }

  formatFileSize(size: number) {
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
    return `${(size / (1024 * 1024)).toFixed(size < 10 * 1024 * 1024 ? 1 : 0)} MB`
  }

  private isAllowedAttachment(file: File) {
    const ext = `.${file.name.split('.').pop()?.toLowerCase() || ''}`
    return this.attachmentAccept.split(',').includes(ext)
  }

  private showAttachmentMessage(message: string) {
    try {
      Snackbar.show({ pos: 'bottom-left', text: message, duration: 3600 })
    } catch {}
  }

  moveImage(image: NoteImageI) {
    image.placement = image.placement === 'top' ? 'bottom' : 'top'
    this.queueCoEditAutosave()
  }

  removeImage(imageId: string) {
    this.images = this.images.filter(image => image.id !== imageId)
    this.inputLength.next({ ...this.inputLength.value, body: (this.noteBody?.nativeElement.innerHTML.length || 0) + this.images.length })
    this.queueCoEditAutosave()
  }

  private insertInlineImage(image: NoteImageI) {
    const body = this.noteBody?.nativeElement
    if (!body) return
    body.focus()

    const wrapper = this.buildInlineImageWrapper(image.dataUrl, image.name)

    const range = this.currentBodyRange(body)
    range.deleteContents()
    range.insertNode(wrapper)
    const spacer = document.createElement('div')
    spacer.innerHTML = '<br>'
    wrapper.after(spacer)
    range.setStartAfter(spacer)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    this.lastBodyRange = range.cloneRange()
    this.onNoteBodyInput(body)
  }

  private buildInlineImageWrapper(src: string, alt: string) {
    const wrapper = document.createElement('div')
    wrapper.className = 'inline-note-image-wrap'
    wrapper.contentEditable = 'false'

    const img = document.createElement('img')
    img.className = 'inline-note-image'
    img.src = this.auth.authenticatedImageUrl(src)
    img.alt = alt || ''
    wrapper.appendChild(img)

    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'inline-image-delete-btn H'
    del.setAttribute('aria-label', 'Delete image')
    del.dataset['inlineImageTool'] = 'delete'
    del.innerHTML = '<span class="material-symbols-outlined">close</span>'
    wrapper.appendChild(del)

    return wrapper
  }

  // Adds delete buttons to inline images that came in via saved noteBody HTML
  // (which doesn't include the button markup since it's stripped on save).
  private hydrateInlineImageButtons() {
    const body = this.noteBody?.nativeElement
    if (!body) return
    body.querySelectorAll<HTMLElement>('.inline-note-image-wrap').forEach(wrap => {
      if (wrap.querySelector('.inline-image-delete-btn')) return
      wrap.contentEditable = 'false'
      const del = document.createElement('button')
      del.type = 'button'
      del.className = 'inline-image-delete-btn H'
      del.setAttribute('aria-label', 'Delete image')
      del.dataset['inlineImageTool'] = 'delete'
      del.innerHTML = '<span class="material-symbols-outlined">close</span>'
      wrap.appendChild(del)
    })
  }

  onNoteBodyClick(event: Event) {
    const target = event.target as HTMLElement
    const deleteBtn = target.closest('[data-inline-image-tool="delete"]') as HTMLElement | null
    if (!deleteBtn) return
    event.preventDefault()
    event.stopPropagation()
    const wrap = deleteBtn.closest('.inline-note-image-wrap') as HTMLElement | null
    if (!wrap) return
    // Also remove the trailing <br> spacer that was inserted alongside the wrapper.
    const next = wrap.nextElementSibling
    const body = this.noteBody?.nativeElement
    if (body) {
      const range = document.createRange()
      range.setStartBefore(wrap)
      const hasSpacer = !!next && next.tagName === 'DIV' && next.innerHTML.trim().toLowerCase() === '<br>'
      range.setEndAfter(hasSpacer ? next! : wrap)
      body.focus()
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      // A browser edit command participates in contenteditable's undo stack;
      // direct DOM removal did not.
      const deleted = document.execCommand('delete')
      if (!deleted || wrap.isConnected) {
        wrap.remove()
        if (hasSpacer && next) next.remove()
      }
      this.onNoteBodyInput(body)
    } else {
      wrap.remove()
      if (next && next.tagName === 'DIV' && next.innerHTML.trim().toLowerCase() === '<br>') next.remove()
    }
    this.queueCoEditAutosave()
  }

  private moveInlineObjectToDrop(event: DragEvent) {
    const body = this.noteBody?.nativeElement
    const inlineObject = this.draggedInlineObject
    if (!body || !inlineObject) return

    this.placeCaretFromDrop(event)
    const range = this.currentBodyRange(body)
    if (inlineObject.contains(range.commonAncestorContainer)) {
      this.dragEndInlineImage()
      return
    }

    range.deleteContents()
    range.insertNode(inlineObject)
    const spacer = document.createElement('div')
    spacer.innerHTML = '<br>'
    inlineObject.after(spacer)
    range.setStartAfter(spacer)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    this.onNoteBodyInput(body)
    this.dragEndInlineImage()
  }

  private currentBodyRange(body: HTMLDivElement) {
    const selection = window.getSelection()
    if (selection?.rangeCount) {
      const range = selection.getRangeAt(0)
      if (body.contains(range.commonAncestorContainer)) return range
    }
    if (this.lastBodyRange && body.contains(this.lastBodyRange.commonAncestorContainer)) {
      return this.lastBodyRange.cloneRange()
    }
    const range = document.createRange()
    range.selectNodeContents(body)
    range.collapse(false)
    return range
  }

  private placeCaretFromDrop(event: DragEvent) {
    const body = this.noteBody?.nativeElement
    if (!body) return
    const documentWithCaret = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node, offset: number } | null
    }
    const range = documentWithCaret.caretRangeFromPoint?.(event.clientX, event.clientY)
    const position = documentWithCaret.caretPositionFromPoint?.(event.clientX, event.clientY)
      const nextRange = range || document.createRange()
    if (!range && position) nextRange.setStart(position.offsetNode, position.offset)
    const inlineObject = this.draggedInlineObject
    if (inlineObject && inlineObject.contains(nextRange.commonAncestorContainer)) return
    if (body.contains(nextRange.commonAncestorContainer)) {
      nextRange.collapse(true)
      this.lastBodyRange = nextRange.cloneRange()
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(nextRange)
    }
  }


  //? checkboxes  --------------------------------------------------

  cboxPhKeyDown($event: KeyboardEvent) {
    if ($event.isComposing || $event.keyCode === 229) return
    if (this.handleCboxHistoryKey($event)) return
    if (this.moveCboxFocusVertically($event, $event.target as HTMLElement)) return
    // Rows are created from what was typed (input), never from the key: Ctrl+V, Enter and Space make nothing here.
    if ($event.key === 'Enter') $event.preventDefault()
  }

  /** Typed text in the placeholder becomes a row. Text of an input method is taken when the composition ends. */
  cboxPhInput(event?: Event) {
    if ((event as InputEvent | undefined)?.isComposing) return
    const placeholder = this.cboxPh?.nativeElement
    if (!placeholder) return
    const text = (placeholder.textContent || '').replace(/\u00a0/g, ' ')
    placeholder.replaceChildren()
    if (!text.trim()) return
    this.addCheckBox(escapeHtml(text))
    this.cd.detectChanges()
    this.focusLastCboxInput()
  }

  /** Ctrl/Cmd+Z, Shift+Z and Ctrl+Y undo or redo the checklist structure when it was the latest change. */
  private handleCboxHistoryKey(event: KeyboardEvent): boolean {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return false
    const key = event.key.toLowerCase()
    const command = key === 'z' ? (event.shiftKey ? 'redo' : 'undo') : key === 'y' ? 'redo' : undefined
    if (!command || !this.shouldUseCboxHistory(command)) return false
    event.preventDefault()
    this.stepCboxHistory(command)
    return true
  }

  cboxPhClick() {
    requestAnimationFrame(() => this.cboxPh?.nativeElement.focus())
  }

  private focusLastCboxInput() {
    this.focusCboxInputElement(document.querySelector(`[data-cbox-last="true"]`))
  }

  addCheckBox(data: string, insertAfterId?: number) {
    return this.addCheckBoxes([data], insertAfterId)[0]
  }

  /** Adds one row per entry (a single undo step), after the given row at its indent, or at the end. */
  addCheckBoxes(data: string[], insertAfterId?: number) {
    this.syncCboxDomIntoModel()
    const numericIds = this.checkBoxes
      .map(c => Number(c.id))
      .filter(id => Number.isSafeInteger(id) && id >= 0)
    let nextId = (numericIds.length ? Math.max(...numericIds) : -1) + 1
    const idx = insertAfterId === undefined ? -1 : this.checkBoxes.findIndex(item => item.id === insertAfterId)
    const indentLevel = idx >= 0 ? this.checkboxIndentLevel(this.checkBoxes[idx]) : 0
    const added = data.map(html => ({ done: false, data: html, id: nextId++, indentLevel }))
    if (idx >= 0) this.checkBoxes.splice(idx + 1, 0, ...added)
    else this.checkBoxes.push(...added)
    added.forEach(cb => this.cboxSuggestionEligibleIds.add(cb.id))
    this.inputLength.next({ ...this.inputLength.value, cb: this.checkBoxes.length })
    this.pushCboxHistorySnapshot()
    this.queueCoEditAutosave()
    return added
  }

  /** Several pasted lines in a row become one row each; the text after the caret ends up behind the last line. */
  onCboxPaste(event: ClipboardEvent, id: number) {
    const lines = splitPastedLines(event.clipboardData?.getData('text/plain') || '')
    // Rows take plain text only: a single line is inserted as text too, never the clipboard's markup.
    event.preventDefault()
    if (lines.length < 2) {
      if (lines.length) {
        const row = event.currentTarget as HTMLDivElement
        row.focus()
        document.execCommand('insertText', false, lines[0])
        this.onCboxInput(id, row)
      }
      return
    }
    const row = event.currentTarget as HTMLDivElement
    const tail = this.takeCboxTextAfterCaret(row)
    row.append(document.createTextNode(lines[0]))
    // Do not checkpoint the first half as an independent text edit: the paste
    // plus its new rows is one structural operation and Undo must restore the
    // pre-paste row (including the extracted suffix).
    const rest = lines.slice(1).map(escapeHtml)
    rest[rest.length - 1] += tail
    const added = this.addCheckBoxes(rest, id)
    this.cd.detectChanges()
    this.focusCboxInput(added[added.length - 1].id)
  }

  onCboxPhPaste(event: ClipboardEvent) {
    const lines = splitPastedLines(event.clipboardData?.getData('text/plain') || '')
    if (!lines.length) return
    event.preventDefault()
    this.cboxPh?.nativeElement.replaceChildren()
    this.addCheckBoxes(lines.map(escapeHtml))
    this.cd.detectChanges()
    this.focusLastCboxInput()
  }

  /** Removes the selection and everything behind the caret from the row, returning the latter as HTML. */
  private takeCboxTextAfterCaret(row: HTMLElement) {
    const selection = window.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    if (!range || !row.contains(range.commonAncestorContainer)) return ''
    range.deleteContents()
    const behind = document.createRange()
    behind.setStart(range.startContainer, range.startOffset)
    behind.setEnd(row, row.childNodes.length)
    const holder = document.createElement('div')
    holder.append(behind.extractContents())
    return holder.innerHTML
  }

  private focusCboxInput(id: number) {
    this.focusCboxInputElement(document.querySelector(`[data-cbox-id="${id}"]`))
  }

  private focusCboxInputElement(el: Element | null) {
    if (!(el instanceof HTMLElement)) return
    const id = Number(el.dataset['cboxId'])
    if (Number.isFinite(id)) (this.explicitCboxFocusIds ??= new Set<number>()).add(id)
    el.focus()
    const sel = window.getSelection()
    sel?.selectAllChildren(el)
    sel?.collapseToEnd()
  }

  addCheckBoxFromPlaceholder() {
    const value = this.cboxPh?.nativeElement.innerHTML || ''
    this.cboxPh?.nativeElement.replaceChildren()
    if (value.trim()) this.addCheckBox(value)
  }

  /** A mouse press focuses the row itself and the browser puts the caret at the click; focus handling must leave it there. */
  private cboxPointerFocus = false
  private explicitCboxFocusIds?: Set<number>

  cboxInputMouseDown() {
    this.cboxPointerFocus = true
    setTimeout(() => { this.cboxPointerFocus = false }, 0)
  }

  cboxInputFocus(event: FocusEvent) {
    const el = event.target as HTMLDivElement
    if (this.cboxSuggestionBlurTimer) clearTimeout(this.cboxSuggestionBlurTimer)
    const focusedId = Number(el.dataset['cboxId'])
    this.activeCboxSuggestionRowId = Number.isFinite(focusedId) ? focusedId : undefined
    this.rememberTextHistoryTarget(el)
    if (this.explicitCboxFocusIds?.delete(focusedId)) return
    if (this.cboxPointerFocus) return
    setTimeout(() => {
      const id = Number(el.dataset['cboxId'])
      const pending = this.pendingCboxFocusPoint
      if (pending && pending.id === id) {
        this.pendingCboxFocusPoint = undefined
        this.placeCboxCaretAtPoint(el, pending.x, pending.y)
        return
      }
      const range = document.createRange()
      const sel = window.getSelection()
      range.selectNodeContents(el)
      range.collapse(false)
      sel?.removeAllRanges()
      sel?.addRange(range)
    }, 0)
  }

  cboxInputBlur(id: number) {
    if (this.cboxSuggestionBlurTimer) clearTimeout(this.cboxSuggestionBlurTimer)
    this.cboxSuggestionBlurTimer = setTimeout(() => {
      const focused = document.activeElement as HTMLElement | null
      if (focused?.closest(`[data-cbox-suggestion-draft-id="${id}"]`)) return
      if (this.activeCboxSuggestionRowId === id) {
        this.activeCboxSuggestionRowId = undefined
        this.cd.detectChanges()
      }
    }, 150)
  }

  cboxTextTouchStart(event: TouchEvent, id: number, el: HTMLDivElement) {
    const touch = event.touches[0]
    if (!touch) return
    const wasFocused = document.activeElement === el
    if (!wasFocused) el.contentEditable = 'false'
    this.cboxTextTouch = {
      id,
      x: touch.clientX,
      y: touch.clientY,
      moved: false,
      wasFocused,
      disabledEditing: !wasFocused
    }
  }

  cboxTextTouchMove(event: TouchEvent, id: number, el: HTMLDivElement) {
    const touch = event.touches[0]
    const start = this.cboxTextTouch
    if (!touch || !start || start.id !== id) return
    const dx = Math.abs(touch.clientX - start.x)
    const dy = Math.abs(touch.clientY - start.y)
    if (dx <= 10 && dy <= 10) return

    start.moved = true
    this.pendingCboxFocusPoint = undefined
    if (!start.wasFocused && document.activeElement === el) el.blur()
  }

  cboxTextTouchCancel(id: number, el: HTMLDivElement) {
    if (this.cboxTextTouch?.id === id) {
      if (this.cboxTextTouch.disabledEditing) el.contentEditable = 'true'
      this.cboxTextTouch = undefined
    }
  }

  focusCboxFromTouch(event: TouchEvent, id: number, el: HTMLDivElement) {
    const touch = event.changedTouches[0]
    if (!touch) return
    const start = this.cboxTextTouch
    this.cboxTextTouch = undefined
    if (!start || start.id !== id) return
    if (start.disabledEditing) el.contentEditable = 'true'
    const dx = Math.abs(touch.clientX - start.x)
    const dy = Math.abs(touch.clientY - start.y)
    if (start.moved || dx > 10 || dy > 10) {
      this.pendingCboxFocusPoint = undefined
      if (!start.wasFocused && document.activeElement === el) el.blur()
      return
    }

    this.pendingCboxFocusPoint = { id, x: touch.clientX, y: touch.clientY }
    if (document.activeElement !== el) {
      el.focus({ preventScroll: true })
    }
    requestAnimationFrame(() => {
      const pending = this.pendingCboxFocusPoint
      if (pending && pending.id === id && document.activeElement === el) {
        this.pendingCboxFocusPoint = undefined
        this.placeCboxCaretAtPoint(el, pending.x, pending.y)
      }
    })
  }

  private placeCboxCaretAtPoint(el: HTMLDivElement, x: number, y: number) {
    const doc = document as Document & {
      caretRangeFromPoint?: (x: number, y: number) => Range | null,
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node, offset: number } | null
    }
    let range = doc.caretRangeFromPoint?.(x, y) || null
    if (!range) {
      const position = doc.caretPositionFromPoint?.(x, y)
      if (position) {
        range = document.createRange()
        range.setStart(position.offsetNode, position.offset)
      }
    }
    if (!range || !el.contains(range.commonAncestorContainer)) {
      range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
    } else {
      range.collapse(true)
    }
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  }

  onCboxInput(id: number, el?: HTMLDivElement) {
    if (!this.checkBoxes.some(candidate => candidate.id === id)) return
    if (el) this.cboxSuggestionDraftValues.set(id, el.innerHTML)
    this.dismissedCboxSuggestionIds.delete(id)
    this.syncCboxDomIntoModel()
    this.cboxHistory.textInput(this.checkBoxes)
    this.queueCoEditAutosave()
  }

  completedCboxSuggestions(id: number) {
    if (this.activeCboxSuggestionRowId !== id || !this.cboxSuggestionEligibleIds.has(id) || this.dismissedCboxSuggestionIds.has(id)) return []
    const draft = this.checkBoxes.find(item => item.id === id)
    if (!draft || draft.done) return []
    const query = this.normalizedCboxSuggestionText(this.cboxSuggestionDraftValues.get(id) ?? draft.data)
    if (!query) return []

    return this.checkBoxes
      .filter(item => item.done && this.normalizedCboxSuggestionText(item.data).startsWith(query))
      .slice(0, 5)
  }

  cboxSuggestionLabel(item: CheckboxI) {
    return this.notePlainText(String(item.data || ''))
  }

  cboxSuggestionKeyDown(event: KeyboardEvent, draftId: number, completedId: number, index: number) {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      this.restoreCompletedCboxSuggestion(draftId, completedId, event)
      return
    }
    if (event.key === 'Escape') {
      this.dismissCboxSuggestions(draftId, event, true)
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return

    event.preventDefault()
    event.stopPropagation()
    const buttons = this.cboxSuggestionButtons(draftId)
    if (!buttons.length) return
    const step = event.key === 'ArrowDown' ? 1 : -1
    buttons[(index + step + buttons.length) % buttons.length]?.focus()
  }

  private focusFirstCboxSuggestion(draftId: number) {
    requestAnimationFrame(() => this.cboxSuggestionButtons(draftId)[0]?.focus())
  }

  private cboxSuggestionButtons(draftId: number) {
    return Array.from(document.querySelectorAll<HTMLButtonElement>(
      `[data-cbox-suggestion-draft-id="${draftId}"] .cbox-restore-suggestion`
    ))
  }

  private dismissCboxSuggestions(draftId: number, event: KeyboardEvent, restoreDraftFocus = false) {
    event.preventDefault()
    event.stopPropagation()
    this.dismissedCboxSuggestionIds.add(draftId)
    this.cd.detectChanges()

    if (restoreDraftFocus) {
      requestAnimationFrame(() => {
        const draft = document.querySelector(`[data-cbox-id="${draftId}"]`) as HTMLDivElement | null
        draft?.focus({ preventScroll: true })
      })
    }
  }

  restoreCompletedCboxSuggestion(draftId: number, completedId: number, event?: Event) {
    event?.preventDefault()
    event?.stopPropagation()
    this.syncCboxDomIntoModel()

    const draftIndex = this.checkBoxes.findIndex(item => item.id === draftId)
    const completedIndex = this.checkBoxes.findIndex(item => item.id === completedId && item.done)
    if (draftIndex < 0 || completedIndex < 0 || draftId === completedId) return

    const draftIndent = this.checkboxIndentLevel(this.checkBoxes[draftIndex])
    const subtreeIndexes = [completedIndex, ...this.childIndexesForParent(completedIndex)]
    const subtreeIds = new Set(subtreeIndexes.map(index => this.checkBoxes[index].id))
    const baseIndent = this.checkboxIndentLevel(this.checkBoxes[completedIndex])
    const indentDelta = draftIndent - baseIndent
    const restored = subtreeIndexes.map(index => ({
      ...this.checkBoxes[index],
      done: false,
      indentLevel: normalizeIndentLevel(this.checkboxIndentLevel(this.checkBoxes[index]) + indentDelta)
    }))
    const removedBeforeDraft = subtreeIndexes.filter(index => index < draftIndex).length
    const remaining = this.checkBoxes.filter(item => item.id !== draftId && !subtreeIds.has(item.id))
    const insertAt = Math.max(0, Math.min(draftIndex - removedBeforeDraft, remaining.length))
    remaining.splice(insertAt, 0, ...restored)

    this.checkBoxes = normalizeIndentLevels(remaining)
    this.noteToEdit.checkBoxes = this.checkBoxes
    this.cboxSuggestionEligibleIds.delete(draftId)
    this.cboxSuggestionDraftValues.delete(draftId)
    this.dismissedCboxSuggestionIds.delete(draftId)
    this.activeCboxSuggestionRowId = undefined
    this.inputLength.next({ ...this.inputLength.value, cb: this.checkBoxes.length })
    this.pushCboxHistorySnapshot()
    this.cd.detectChanges()
    this.queueCoEditAutosave()

    requestAnimationFrame(() => {
      const restoredEl = document.querySelector(`[data-cbox-id="${completedId}"]`) as HTMLDivElement | null
      restoredEl?.focus({ preventScroll: true })
    })
  }

  private normalizedCboxSuggestionText(value: unknown) {
    return this.notePlainText(String(value || '')).toLocaleLowerCase().trim()
  }

  cBoxKeyDown($event: KeyboardEvent, id: number) {
    // Keys pressed while an input method is composing (Enter confirms a candidate) are not commands for the list.
    if ($event.isComposing || $event.keyCode === 229) return
    let target = $event.target as HTMLDivElement
    const suggestions = this.completedCboxSuggestions(id)
    if ($event.key === 'Escape' && suggestions.length) {
      this.dismissCboxSuggestions(id, $event)
      return
    }
    if ($event.key === 'Tab') {
      if (!$event.shiftKey && suggestions.length) {
        $event.preventDefault()
        $event.stopPropagation()
        this.focusFirstCboxSuggestion(id)
        return
      }
      $event.preventDefault()
      this.adjustCboxIndentLevel(id, $event.shiftKey ? -1 : 1)
      return
    }
    if (this.handleCboxHistoryKey($event)) return
    if (this.moveCboxFocusVertically($event, target, suggestions.length > 0)) return
    if ($event.key === 'Enter') {
      $event.preventDefault()
      this.splitCboxRowAtCaret(id, target)
      return
    }
    if ($event.key === 'Backspace' && this.isCaretAtRowStart(target)) {
      $event.preventDefault()
      this.backspaceAtRowStart(id, target)
    }
  }

  /**
   * Up/Down at the first/last line of a row move the caret to the row above/below, at the same horizontal position,
   * and through the "List item" placeholder into the completed rows. Anywhere else (a wrapped line inside the row,
   * a selection, a modifier key, no neighbour) the key keeps its native behaviour. With matching completed items
   * offered below the row, Down goes to them first.
   */
  private moveCboxFocusVertically(event: KeyboardEvent, from: HTMLElement, hasSuggestions = false): boolean {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false
    const up = event.key === 'ArrowUp'
    const caret = this.collapsedCaretPosition(from)
    if (!caret || !(up ? caret.onFirstLine : caret.onLastLine)) return false
    if (!up && hasSuggestions) {
      event.preventDefault()
      const draftId = Number(from.dataset['cboxId'])
      if (Number.isFinite(draftId)) this.focusFirstCboxSuggestion(draftId)
      return true
    }
    const target = this.neighbouringCboxRow(from, up)
    if (!target) return false
    event.preventDefault()
    // Keep aiming for the column the first press started from while the caret has not been moved since.
    const goal = this.cboxGoalColumn
    const x = goal && goal.row === from && Math.abs(goal.caretLeft - caret.left) < 1 ? goal.x : caret.left
    this.focusCboxRowAtColumn(target, x, up)
    const landed = this.collapsedCaretPosition(target)
    this.cboxGoalColumn = landed ? { row: target, x, caretLeft: landed.left } : undefined
    return true
  }

  /** The horizontal position Up/Down aim for, kept across rows too short to hold it, as in a text field. */
  private cboxGoalColumn?: { row: HTMLElement, x: number, caretLeft: number }

  /** Where the caret is within a row, or null when there is a selection, the caret is elsewhere, or it cannot be measured. */
  private collapsedCaretPosition(row: HTMLElement): { left: number, onFirstLine: boolean, onLastLine: boolean } | null {
    const selection = window.getSelection()
    if (!selection?.rangeCount || !selection.isCollapsed || !row.contains(selection.anchorNode)) return null
    const lines = document.createRange()
    lines.selectNodeContents(row)
    const lineRects = Array.from(lines.getClientRects()).filter(rect => rect.height > 0)
    // A row with nothing in it is one empty line, whose caret there is no rectangle for.
    if (!lineRects.length) return row.textContent ? null : { left: row.getBoundingClientRect().left, onFirstLine: true, onLastLine: true }
    const caret = this.caretRectOf(selection.getRangeAt(0))
    if (!caret) return null
    const firstTop = Math.min(...lineRects.map(rect => rect.top))
    const lastBottom = Math.max(...lineRects.map(rect => rect.bottom))
    const slack = caret.height * 0.5
    return { left: caret.left, onFirstLine: caret.top - firstTop < slack, onLastLine: lastBottom - caret.bottom < slack }
  }

  /**
   * A rectangle for a collapsed caret. One between a row's children, which is where focusing a row and selecting its
   * contents leave it, has none of its own, so the text beside it is measured instead.
   */
  private caretRectOf(range: Range): { left: number, top: number, bottom: number, height: number } | undefined {
    const own = Array.from(range.getClientRects()).find(rect => rect.height > 0)
    if (own) return own
    const container = range.startContainer
    if (container.nodeType !== Node.ELEMENT_NODE) return undefined
    const textOf = (node: Node) => {
      const texts: Text[] = []
      if (node.nodeType === Node.TEXT_NODE) texts.push(node as Text)
      else for (const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT); walker.nextNode();) texts.push(walker.currentNode as Text)
      return texts.filter(text => text.length > 0)
    }
    const children = Array.from(container.childNodes)
    let beside: { text: Text, atEnd: boolean } | undefined
    for (let i = range.startOffset - 1; i >= 0 && !beside; i--) {
      const text = textOf(children[i]).pop()
      if (text) beside = { text, atEnd: true }
    }
    for (let i = range.startOffset; i < children.length && !beside; i++) {
      const text = textOf(children[i])[0]
      if (text) beside = { text, atEnd: false }
    }
    if (!beside) return undefined
    const probe = document.createRange()
    probe.setStart(beside.text, beside.atEnd ? beside.text.length - 1 : 0)
    probe.setEnd(beside.text, beside.atEnd ? beside.text.length : 1)
    const rect = Array.from(probe.getClientRects()).find(r => r.height > 0)
    return rect && { left: beside.atEnd ? rect.right : rect.left, top: rect.top, bottom: rect.bottom, height: rect.height }
  }

  /** The editable row above or below, in page order: the rows of this editor plus its "List item" placeholder. */
  private neighbouringCboxRow(from: HTMLElement, up: boolean): HTMLElement | undefined {
    const container = this.noteContainer?.nativeElement
    if (!container) return undefined
    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-cbox-id]'))
    const placeholder = this.cboxPh?.nativeElement
    if (placeholder && container.contains(placeholder)) {
      const before = rows.findIndex(row => placeholder.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
      rows.splice(before < 0 ? rows.length : before, 0, placeholder)
    }
    return rows[rows.indexOf(from) + (up ? -1 : 1)]
  }

  /** Focuses the row with the caret at x on its last line (arriving from below) or first line (arriving from above). */
  private focusCboxRowAtColumn(row: HTMLElement, x: number, onLastLine: boolean) {
    const id = Number(row.dataset['cboxId'])
    // The focus handler would otherwise move the caret to the end of the row.
    if (Number.isFinite(id)) (this.explicitCboxFocusIds ??= new Set<number>()).add(id)
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
    const lines = document.createRange()
    lines.selectNodeContents(row)
    const lineRects = Array.from(lines.getClientRects()).filter(rect => rect.height > 0)
    const box = row.getBoundingClientRect()
    const line = onLastLine
      ? lineRects.reduce((last, rect) => rect.bottom > last.bottom ? rect : last, lineRects[0] ?? box)
      : lineRects.reduce((first, rect) => rect.top < first.top ? rect : first, lineRects[0] ?? box)
    this.placeCboxCaretAtPoint(row as HTMLDivElement, x, line.top + line.height / 2)
  }

  /** Enter: the row keeps the text before the caret, a new row after it gets the rest (formatting kept on both sides). */
  private splitCboxRowAtCaret(id: number, row: HTMLDivElement) {
    this.syncCboxDomIntoModel()
    const tail = this.takeCboxTextAfterCaret(row)
    const split = splitChecklistRow(this.checkBoxes, id, row.innerHTML, tail)
    if (!split) return
    const created = split.find(cb => !this.checkBoxes.some(existing => existing.id === cb.id))!
    this.checkBoxes = split
    this.cboxSuggestionEligibleIds.add(created.id)
    this.inputLength.next({ ...this.inputLength.value, cb: this.checkBoxes.length })
    this.pushCboxHistorySnapshot()
    this.queueCoEditAutosave()
    this.cd.detectChanges()
    const next = document.querySelector(`[data-cbox-id="${created.id}"]`)
    if (next instanceof HTMLElement) this.focusCboxInputAtStart(next)
  }

  /** True when the caret is collapsed at the very start of the row: nothing but empty markup before it. */
  private isCaretAtRowStart(row: HTMLElement) {
    const selection = window.getSelection()
    if (!selection?.rangeCount || !selection.isCollapsed || !row.contains(selection.anchorNode)) return false
    const before = document.createRange()
    before.setStart(row, 0)
    before.setEnd(selection.anchorNode!, selection.anchorOffset)
    return before.toString() === '' && !before.cloneContents().querySelector('img, br')
  }

  /** Backspace at a row's start: an empty row is deleted (caret to the end of the previous row), text moves into the previous visible row. */
  private backspaceAtRowStart(id: number, row: HTMLDivElement) {
    this.syncCboxDomIntoModel()
    const current = this.checkBoxes.find(cb => cb.id === id)
    if (!current) return
    const sameSection = (cb: CheckboxI) => !this.preferences.value.moveCompletedChecklistItemsToBottom || cb.done === current.done
    const visibleIds = Array.from(document.querySelectorAll<HTMLElement>('[data-cbox-id]'))
      .map(element => Number(element.dataset['cboxId']))
      .filter(rowId => { const cb = this.checkBoxes.find(item => item.id === rowId); return !!cb && sameSection(cb) })
    const previousId = visibleIds[visibleIds.indexOf(id) - 1]
    const previousElement = previousId === undefined ? null : document.querySelector<HTMLElement>(`[data-cbox-id="${previousId}"]`)
    const junction = previousElement?.textContent?.length ?? 0
    const merged = mergeChecklistRow(this.checkBoxes, id, visibleIds)
    if (!merged) return
    this.checkBoxes = merged
    this.cboxSuggestionEligibleIds.delete(id)
    this.cboxSuggestionDraftValues.delete(id)
    this.dismissedCboxSuggestionIds.delete(id)
    if (this.activeCboxSuggestionRowId === id) this.activeCboxSuggestionRowId = undefined
    this.inputLength.next({ ...this.inputLength.value, cb: this.checkBoxes.length })
    this.pushCboxHistorySnapshot()
    this.queueCoEditAutosave()
    this.cd.detectChanges()
    if (previousId === undefined) return
    const target = document.querySelector<HTMLElement>(`[data-cbox-id="${previousId}"]`)
    if (!target) return
    (this.explicitCboxFocusIds ??= new Set<number>()).add(previousId)
    target.focus()
    this.placeCaretAtTextOffset(target, junction)
  }

  private placeCaretAtTextOffset(element: HTMLElement, offset: number) {
    const range = document.createRange()
    range.selectNodeContents(element)
    range.collapse(false)
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    let remaining = offset
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0
      if (remaining <= length) {
        range.setStart(node, remaining)
        range.collapse(true)
        break
      }
      remaining -= length
    }
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  private focusCboxInputAtStart(el: HTMLElement) {
    const id = Number(el.dataset['cboxId'])
    if (Number.isFinite(id)) (this.explicitCboxFocusIds ??= new Set<number>()).add(id)
    el.focus()
    const range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  cboxPrepareDrag(id: number) {
    this.dragReadyCboxId = id
  }

  cboxCancelDrag() {
    this.dragReadyCboxId = undefined
  }

  cboxDragStart(id: number, event: DragEvent) {
    this.syncCboxDomIntoModel()
    this.draggedCboxId = id
    this.cboxDragOrderChanged = false
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      const row = event.currentTarget as HTMLElement
      this.createCboxDragImage(row, event.clientX, event.clientY)
      this.moveCboxDragImage(event)
      event.dataTransfer.setDragImage(this.getTransparentDragImage(), 0, 0)
    }
  }

  onNoteBodyInput(body: HTMLDivElement) {
    this.dismissMobileNewNoteStarters()
    this.queueBodyLengthUpdate(body)
    this.queueCoEditAutosave()
  }

  /** Serializing the body per keystroke is wasted work; the length only drives empty/non-empty cues. */
  private queueBodyLengthUpdate(body: HTMLDivElement) {
    if (this.bodyLengthPending) return
    this.bodyLengthPending = true
    this.lifecycle.frame(() => {
      this.bodyLengthPending = false
      this.updateInputLength({ body: this.cleanEditorBodyForSave(body.innerHTML).length })
    })
  }

  /** The title is one line of plain text: Enter moves on to the body (or the first row), and no formatting shortcut applies. */
  onNoteTitleKeyDown(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      this.focusAfterTitle()
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && ['b', 'i', 'u'].includes(event.key.toLowerCase())) event.preventDefault()
  }

  private focusAfterTitle() {
    const body = this.noteBody?.nativeElement
    const row = document.querySelector<HTMLElement>('[data-cbox-id]')
    const next = body ?? row ?? this.cboxPh?.nativeElement
    if (next) this.focusCboxInputAtStart(next)
  }

  onNoteTitleInput() {
    this.dismissMobileNewNoteStarters()
    this.updateInputLength({ title: this.noteTitle.nativeElement.innerHTML.length })
    this.queueCoEditAutosave()
  }

  private queueCoEditAutosave() {
    this.userInputSinceOpen = true
    this.queueEditorSessionCapture()
    if (!this.isEditing || !this.noteToEdit.id || !this.isSharedEditingNote()) return
    this.autoSaveSubject.next()
  }

  private isSharedEditingNote() {
    const me = this.auth.currentUser?.id
    return !!(
      this.activeEditors.length ||
      (this.noteToEdit.ownerUserId && me && this.noteToEdit.ownerUserId !== me) ||
      this.noteToEdit.collaborators?.length
    )
  }

  private extractUrlsFromHtml(html: string) {
    return extractUrlsFromHtml(html)
  }

  private decorateLinksForEditor(html: string) {
    const displayHtml = this.auth.authenticatedImageHtml(html || '')
    return this.preferences.value.richLinkPreviews ? decorateLinks(displayHtml) : displayHtml
  }

  private cleanEditorBodyForSave(html: string) {
    return stripEditorChrome(this.auth.canonicalImageHtml(html || ''))
  }

  /**
   * Keeps link preview slots in step with the links in the body. The body is rewritten only when that is needed (previews
   * on and the set of URLs changed, or previews off and slots left over): a rewrite loses undo history, so pasting plain
   * text or changing an unrelated preference must not do it. The caret stays where it was and the editor's image delete
   * buttons are attached again.
   */
  private decorateCurrentBodyLinks() {
    const body = this.noteBody?.nativeElement
    if (!body || this.destroyed) return
    const slots = Array.from(body.querySelectorAll<HTMLElement>('.editor-link-preview-slot'))
    const slotUrls = new Set(slots.map(slot => slot.dataset['url'] || ''))
    const cleaned = this.cleanEditorBodyForSave(body.innerHTML)
    const wanted = this.preferences.value.richLinkPreviews ? new Set(extractUrlsFromHtml(cleaned, Infinity)) : new Set<string>()
    if (wanted.size === slotUrls.size && [...wanted].every(url => slotUrls.has(url))) return
    this.editorPreviewGeneration++
    this.updateHtmlWithCursorPreservation(body, this.decorateLinksForEditor(cleaned))
    this.hydrateEditorLinkPreviews()
    this.hydrateInlineImageButtons()
  }

  private queueEditorLinkDecoration() {
    if (this.editorLinkDecorationFrame) cancelAnimationFrame(this.editorLinkDecorationFrame)
    this.editorLinkDecorationFrame = requestAnimationFrame(() => {
      this.editorLinkDecorationFrame = undefined
      if (this.destroyed) return
      const body = this.noteBody?.nativeElement
      if (!body) return
      this.decorateCurrentBodyLinks()
      this.onNoteBodyInput(body)
    })
  }

  private hydrateEditorLinkPreviews() {
    if (!this.preferences.value.richLinkPreviews) return
    const body = this.noteBody?.nativeElement
    if (!body || this.destroyed) return
    const generation = this.editorPreviewGeneration
    body.querySelectorAll<HTMLElement>('.editor-link-preview-slot:not([data-hydrated])').forEach(slot => {
      const url = slot.dataset['url']
      if (!url) return
      slot.dataset['hydrated'] = 'true'
      slot.replaceChildren(this.editorPreviewShell(url))
      this.notesService.getLinkPreview(url)
        .then(preview => {
          if (!this.isLiveEditorPreviewSlot(slot, generation)) return
          slot.replaceChildren(this.editorPreviewCard(url, preview))
        })
        .catch(() => {
          if (!this.isLiveEditorPreviewSlot(slot, generation)) return
          slot.replaceChildren(this.editorPreviewCard(url))
        })
    })
  }

  private isLiveEditorPreviewSlot(slot: HTMLElement, generation: number) {
    const body = this.noteBody?.nativeElement
    return !this.destroyed
      && generation === this.editorPreviewGeneration
      && !!body
      && slot.isConnected
      && body.contains(slot)
  }

  private editorPreviewShell(url: string) {
    const card = document.createElement('span')
    card.className = 'editor-link-preview-card loading'
    card.contentEditable = 'false'
    card.textContent = this.linkDomain(url)
    card.prepend(this.editorPreviewRemoveButton())
    return card
  }

  private editorPreviewCard(url: string, preview?: LinkPreviewData) {
    const card = document.createElement('span')
    card.className = 'editor-link-preview-card'
    card.contentEditable = 'false'
    card.draggable = true
    card.title = preview?.url || url
    card.addEventListener('click', event => {
      event.stopPropagation()
      window.open(preview?.url || url, '_blank', 'noopener,noreferrer')
    })
    card.append(this.editorPreviewRemoveButton())

    if (preview?.image) {
      const img = document.createElement('img')
      img.className = 'editor-link-preview-thumb'
      img.src = preview.image
      img.alt = preview.title || ''
      img.addEventListener('error', () => img.remove())
      card.append(img)
    }

    const text = document.createElement('span')
    text.className = 'editor-link-preview-text'
    const title = document.createElement('span')
    title.className = 'editor-link-preview-title'
    title.textContent = preview?.title || this.linkDomain(url) || url
    const domain = document.createElement('span')
    domain.className = 'editor-link-preview-domain'
    domain.textContent = preview?.domain || this.linkDomain(url)
    text.append(title, domain)
    card.append(text)

    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = 'editor-link-preview-action'
    copy.title = 'Copy link'
    copy.innerHTML = '<span class="material-symbols-outlined">link</span>'
    copy.addEventListener('click', event => {
      event.stopPropagation()
      this.copyLink(url)
      copy.title = 'Copied'
      setTimeout(() => copy.title = 'Copy link', 1200)
    })

    const open = document.createElement('button')
    open.type = 'button'
    open.className = 'editor-link-preview-action'
    open.title = 'Open link'
    open.innerHTML = '<span class="material-symbols-outlined">open_in_new</span>'
    open.addEventListener('click', event => {
      event.stopPropagation()
      window.open(preview?.url || url, '_blank', 'noopener,noreferrer')
    })
    card.append(copy, open)
    return card
  }

  private editorPreviewRemoveButton() {
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'editor-link-preview-remove'
    remove.title = 'Show link as text'
    remove.setAttribute('aria-label', 'Show link as text')
    remove.innerHTML = '<span class="material-symbols-outlined">close</span>'
    remove.addEventListener('mousedown', event => event.stopPropagation())
    remove.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      const slot = remove.closest('.editor-link-preview-slot') as HTMLElement | null
      if (slot) {
        const hiddenLink = document.createElement('span')
        hiddenLink.className = 'editor-hidden-link'
        if (slot.dataset['originalIsText'] === 'true') {
          hiddenLink.textContent = slot.dataset['originalHtml'] || slot.dataset['url'] || ''
        } else {
          const template = document.createElement('template')
          template.innerHTML = slot.dataset['originalHtml'] || ''
          hiddenLink.append(template.content)
        }
        const body = this.noteBody?.nativeElement
        let replaced = false
        if (body?.contains(slot)) {
          const range = document.createRange()
          range.selectNode(slot)
          body.focus()
          const selection = window.getSelection()
          selection?.removeAllRanges()
          selection?.addRange(range)
          replaced = document.execCommand('insertHTML', false, hiddenLink.outerHTML)
        }
        if (!replaced) slot.replaceWith(hiddenLink)
      }
      if (this.noteBody?.nativeElement) this.onNoteBodyInput(this.noteBody.nativeElement)
    })
    return remove
  }

  private async copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      const textarea = document.createElement('textarea')
      textarea.value = url
      textarea.style.position = 'fixed'
      textarea.style.opacity = '0'
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      textarea.remove()
    }
  }

  private linkDomain(url: string) {
    try {
      return new URL(url).hostname.replace(/^www\./, '')
    } catch {
      return ''
    }
  }

  /**
   * The bar opened with the A button closes when the user clicks anywhere else (selecting text then brings up the floating
   * bar instead). While the button is held in the text the floating bar waits for the drag to end, so it is never in the way.
   */
  @HostListener('document:mousedown', ['$event'])
  onDocumentMouseDown(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null
    const inText = !!target && (this.noteBody?.nativeElement.contains(target) || this.noteTitle?.nativeElement.contains(target) || !!target.closest('[data-cbox-id]'))
    // On the phone the bar is the editing aid: a tap in the text (moving the caret) must not close it.
    const keepsBarOpen = inText && this.shouldUseMobileFormattingBar()
    if (this.showTextFormatting && !keepsBarOpen && !target?.closest('.text-format-toolbar, .text-format-trigger, .mobile-icon.format')) {
      this.showTextFormatting = false
    }
    if (event.button === 0 && inText) this.pointerSelecting = true
  }

  @HostListener('document:mouseup')
  onDocumentMouseUp() {
    if (!this.pointerSelecting) return
    this.pointerSelecting = false
    this.scheduleSelectionFormattingUpdate()
  }

  /** Escape closes the formatting bar first; it only reaches the note (and closes it) when the bar is already closed. */
  @HostListener('keydown.escape', ['$event'])
  onEditorEscape(event: Event) {
    if (!this.showTextFormatting) return
    this.showTextFormatting = false
    event.preventDefault()
    event.stopPropagation()
  }

  toggleTextFormatting(event: Event) {
    event.stopPropagation()
    this.showTextFormatting = !this.showTextFormatting
    if (this.showTextFormatting) this.showSelectionFormatting = false
  }

  private scheduleSelectionFormattingUpdate() {
    if (this.textSelectionFrame) return
    this.textSelectionFrame = requestAnimationFrame(() => {
      this.textSelectionFrame = undefined
      this.zone.run(() => this.updateSelectionFormatting())
    })
  }

  private updateSelectionFormatting() {
    if (this.destroyed || this.showTextFormatting || this.pointerSelecting || this.isDrawingNote || !this.canFormatText() || this.shouldUseMobileFormattingBar()) {
      this.showSelectionFormatting = false
      return
    }
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
      this.showSelectionFormatting = false
      return
    }
    const range = selection.getRangeAt(0)
    if (!this.selectionBelongsToTextEditor(range)) {
      this.showSelectionFormatting = false
      return
    }
    // The pointer (or caret) is at the end the selection was extended to. Put the bar at the other end, so selecting
    // upwards does not run into it: below the last line then, above the first line otherwise.
    const backward = this.isBackwardSelection(selection)
    const rect = backward ? this.lastVisibleRangeRect(range) : this.firstVisibleRangeRect(range)
    const noteRect = this.noteMain?.nativeElement.getBoundingClientRect()
    if (!rect || !noteRect) {
      this.showSelectionFormatting = false
      return
    }
    const toolbarHalfWidth = 132
    const minLeft = toolbarHalfWidth + 8
    const maxLeft = Math.max(minLeft, noteRect.width - toolbarHalfWidth - 8)
    const left = Math.min(maxLeft, Math.max(minLeft, rect.left + rect.width / 2 - noteRect.left))
    const below = rect.bottom - noteRect.top + 8
    let top = backward ? below : rect.top - noteRect.top - 48
    if (backward && below + 40 > noteRect.height) top = this.firstVisibleRangeRect(range).top - noteRect.top - 48
    if (!backward && top < 8) top = below
    this.selectionFormattingStyle = {
      left: `${left}px`,
      top: `${Math.min(noteRect.height - 48, Math.max(8, top))}px`
    }
    this.showSelectionFormatting = true
  }

  private selectionBelongsToTextEditor(range: Range) {
    const container = range.commonAncestorContainer
    const element = container.nodeType === Node.ELEMENT_NODE
      ? container as Element
      : container.parentElement
    if (!element) return false
    const body = this.noteBody?.nativeElement
    return !!(body?.contains(element) || element.closest('[data-cbox-id]'))
  }

  private lastVisibleRangeRect(range: Range) {
    const rects = Array.from(range.getClientRects()).filter(rect => rect.width || rect.height)
    return rects[rects.length - 1] || range.getBoundingClientRect()
  }

  /** True when the selection was extended towards the start of the text (its focus is before its anchor). */
  private isBackwardSelection(selection: Selection) {
    if (!selection.anchorNode || !selection.focusNode) return false
    const probe = document.createRange()
    probe.setStart(selection.anchorNode, selection.anchorOffset)
    probe.setEnd(selection.focusNode, selection.focusOffset)
    // A range cannot end before it starts, so it collapses onto the focus when the focus comes first.
    return probe.collapsed && !selection.isCollapsed
  }

  private firstVisibleRangeRect(range: Range) {
    const rects = Array.from(range.getClientRects()).filter(rect => rect.width || rect.height)
    return rects[0] || range.getBoundingClientRect()
  }

  private shouldUseMobileFormattingBar() {
    return window.matchMedia('(max-width: 599px), (max-height: 500px) and (orientation: landscape)').matches
  }

  rememberTextHistoryTarget(target?: HTMLElement | null) {
    if (!target?.isContentEditable) return
    this.textHistoryTarget = target
  }

  runTextHistory(command: 'undo' | 'redo', event: Event) {
    event.preventDefault()
    event.stopPropagation()

    if (this.shouldUseCboxHistory(command)) {
      this.stepCboxHistory(command)
      return
    }

    const target = this.activeTextHistoryTarget()
    target?.focus({ preventScroll: true })
    document.execCommand(command)
    this.scheduleTextHistoryRefresh()
  }

  private activeTextHistoryTarget() {
    const active = document.activeElement as HTMLElement | null
    if (active?.isContentEditable) {
      this.textHistoryTarget = active
      return active
    }
    if (this.textHistoryTarget?.isConnected) return this.textHistoryTarget
    return this.noteBody?.nativeElement || this.noteTitle?.nativeElement
  }

  private scheduleTextHistoryRefresh() {
    setTimeout(() => {
      this.updateInputLength({
        title: this.noteTitle?.nativeElement.innerHTML.length || 0,
        body: this.noteBody?.nativeElement.innerHTML.length || 0
      })
      this.queueCoEditAutosave()
    }, 0)
  }

  applyTextFormat(command: 'h1' | 'h2' | 'body' | 'bullet' | 'indent' | 'outdent' | 'bold' | 'italic' | 'underline' | 'clear', event: Event) {
    event.preventDefault()
    event.stopPropagation()
    // Block commands (headings, lists) are for the body; inline ones also work in checklist rows. The title takes none.
    const inBody = this.selectionInBody()
    const isBlockCommand = ['h1', 'h2', 'body', 'bullet', 'indent', 'outdent'].includes(command)
    if (isBlockCommand ? !inBody : !(inBody || this.selectionInRow())) return
    if (command === 'h1') document.execCommand('formatBlock', false, 'H1')
    if (command === 'h2') document.execCommand('formatBlock', false, 'H2')
    if (command === 'body') document.execCommand('formatBlock', false, 'DIV')
    if (command === 'bullet') document.execCommand('insertUnorderedList')
    if (command === 'indent') this.indentBodyList(1)
    if (command === 'outdent') this.indentBodyList(-1)
    if (command === 'bold') document.execCommand('bold')
    if (command === 'italic') document.execCommand('italic')
    if (command === 'underline') document.execCommand('underline')
    if (command === 'clear') { if (inBody) this.removeBodyBullets(); document.execCommand('removeFormat') }
    this.scheduleSelectionFormattingUpdate()
    this.updateInputLength({
      title: this.noteTitle?.nativeElement.innerHTML.length || 0,
      body: this.noteBody?.nativeElement.innerHTML.length || 0
    })
    this.queueCoEditAutosave()
  }

  private bodyListDepth(node: Node | null): number {
    return listDepth(node instanceof Element ? node : node?.parentElement, this.noteBody?.nativeElement)
  }

  private selectionInBody(): boolean {
    const node = window.getSelection()?.anchorNode
    return !!node && !!this.noteBody?.nativeElement?.contains(node)
  }

  /** Nesting depth of every list item the selection touches (empty when it is not in a list). */
  private selectedBodyListDepths(): number[] {
    const body = this.noteBody?.nativeElement
    const selection = window.getSelection()
    if (!body || !selection?.rangeCount) return []
    const range = selection.getRangeAt(0)
    return Array.from(body.querySelectorAll('li')).filter(item => range.intersectsNode(item)).map(item => listDepth(item, body))
  }

  private indentBodyList(delta: 1 | -1) {
    const selection = window.getSelection()
    if (!selection?.rangeCount) return
    const anchorDepth = this.bodyListDepth(selection.anchorNode)
    // Indenting moves every selected item one level deeper, so the deepest of them decides whether it still fits.
    const depth = delta === 1 ? Math.max(anchorDepth, ...this.selectedBodyListDepths()) : anchorDepth
    if (delta === 1 ? !canIndentBodyList(depth) : !canOutdentBodyList(depth)) return
    document.execCommand(delta === 1 ? 'indent' : 'outdent')
  }

  /** Removes bullets from the selected lines, however deeply nested. */
  private removeBodyBullets() {
    for (let i = 0; i < MAX_BODY_LIST_LEVELS; i++) {
      const node = window.getSelection()?.anchorNode ?? null
      if (this.bodyListDepth(node) === 0) break
      document.execCommand('insertUnorderedList')
    }
  }

  /** Delete the empty line itself so the surviving item keeps its formatting and children. */
  private closeListGap(item: HTMLLIElement, body: HTMLDivElement, selection: Selection): boolean {
    const list = item.parentElement
    if (!list || !/^(UL|OL)$/.test(list.tagName)) return false
    // A single placeholder break is empty. Spaces, extra breaks, embeds and nested lists are content.
    const empty = (el: Element) => !el.textContent && el.getAttribute('contenteditable') !== 'false' &&
      !el.querySelector('[contenteditable="false"]') &&
      !el.querySelector(':not(br, b, strong, i, em, u, span, a)') && el.querySelectorAll('br').length <= 1
    const previous = item.previousSibling
    const next = item.nextSibling
    const above = list.previousSibling
    let target: Element = item
    if (previous instanceof HTMLLIElement && empty(previous)) {
      previous.remove()
    } else if (next instanceof HTMLLIElement && empty(item)) {
      item.remove()
      target = next
    } else if (!previous && above instanceof HTMLElement && /^(DIV|P)$/.test(above.tagName) &&
        body.contains(above) && empty(above)) {
      above.remove()
    } else return false
    selection.collapse(target, 0)
    this.onNoteBodyInput(body)
    return true
  }

  /**
   * Backspace at the start of a line changes the line's kind instead of merging it: a list item loses its bullet (a second
   * press merges with the line above), a heading becomes a plain line, a quote line drops one quote level.
   */
  private backspaceAtBodyLineStart(event: KeyboardEvent | InputEvent): boolean {
    const body = this.noteBody?.nativeElement
    const selection = window.getSelection()
    if (!body || !selection?.rangeCount || !selection.isCollapsed || !body.contains(selection.anchorNode)) return false
    const node = selection.anchorNode!
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
    const block = element?.closest('li, h1, h2, h3, h4, h5, h6, blockquote')
    if (!block || !body.contains(block)) return false
    // A blockquote holds lines (divs); its line starts at the innermost block around the caret.
    const line = block.tagName === 'BLOCKQUOTE' ? (element?.closest('div, p') ?? block) : block
    if (!body.contains(line) || (line !== block && !block.contains(line))) return false
    const before = document.createRange()
    before.setStart(line, 0)
    before.setEnd(node, selection.anchorOffset)
    if (before.toString() !== '' || before.cloneContents().querySelector('img, br, hr, table')) return false
    event.preventDefault()
    if (block instanceof HTMLLIElement) {
      if (!this.closeListGap(block, body, selection)) this.removeBulletOfItem(block)
    } else if (block.tagName === 'BLOCKQUOTE') document.execCommand('outdent')
    else document.execCommand('formatBlock', false, 'DIV')
    this.scheduleTextHistoryRefresh()
    return true
  }

  /**
   * Takes one list item out of its list as a plain line (`<div>`), splitting the list around it, so the shape is the
   * contract's rather than whatever the browser makes of a toggled list (`b<br>`). A nested item keeps the browser's own
   * outdent. This edit is made on the DOM directly, so it is not a step of the browser's undo history.
   */
  private removeBulletOfItem(item: HTMLLIElement) {
    const list = item.parentElement
    const body = this.noteBody?.nativeElement
    if (!list || !body || !/^(UL|OL)$/.test(list.tagName) || (list.parentElement && /^(UL|OL|LI)$/.test(list.parentElement.tagName))) {
      this.removeBodyBullets()
      return
    }
    const items = Array.from(list.children)
    const index = items.indexOf(item)
    const line = document.createElement('div')
    const sublists: Element[] = []
    for (const child of Array.from(item.childNodes)) {
      if (child instanceof HTMLElement && /^(UL|OL)$/.test(child.tagName)) sublists.push(child)
      else line.append(child)
    }
    if (!line.textContent && !line.querySelector('img')) line.replaceChildren(document.createElement('br'))
    const rest = items.slice(index + 1)
    const tail = rest.length ? list.cloneNode(false) as HTMLElement : null
    if (tail) {
      if (list.tagName === 'OL') tail.setAttribute('start', String((Number(list.getAttribute('start')) || 1) + index + 1))
      tail.append(...rest)
    }
    list.after(line, ...sublists, ...(tail ? [tail] : []))
    item.remove()
    if (!list.children.length) list.remove()
    const caret = document.createRange()
    caret.setStart(line, 0)
    caret.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(caret)
    this.onNoteBodyInput(body)
  }

  // Some virtual keyboards send only beforeinput. A canceled keydown suppresses it.
  onNoteBodyBeforeInput(event: InputEvent) {
    if (event.inputType === 'deleteContentBackward' && event.cancelable && !event.isComposing) {
      this.backspaceAtBodyLineStart(event)
    }
  }

  onNoteBodyKeyDown(event: KeyboardEvent) {
    if (event.key === 'Backspace' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      this.backspaceAtBodyLineStart(event)
      return
    }
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return
    const selection = window.getSelection()
    const depth = this.bodyListDepth(selection?.anchorNode ?? null)
    if (!selection?.rangeCount || depth === 0) return
    // At the deepest level Tab moves focus on instead of trapping the keyboard in the editor.
    if (!event.shiftKey && !canIndentBodyList(Math.max(depth, ...this.selectedBodyListDepths()))) return
    event.preventDefault()
    this.indentBodyList(event.shiftKey ? -1 : 1)
    this.scheduleTextHistoryRefresh()
  }

  togglePinned() {
    const pinned = this.notePin.nativeElement.dataset['pinned'] === 'true'
    this.notePin.nativeElement.dataset['pinned'] = pinned ? 'false' : 'true'
    this.queueCoEditAutosave()
  }

  openDrawingNote(event?: Event) {
    event?.stopPropagation()
    this.toggleNoteVisibility(true)
    this.isDrawingNote = true
    this.isCbox.next(false)
    this.setupDrawingCanvas()
    if (!this.isEditing) document.addEventListener('mousedown', this.mouseDownEvent)
  }

  private setupDrawingCanvas(loadImage = true) {
    setTimeout(() => {
      const canvas = this.drawingCanvas?.nativeElement
      const wrap = this.drawingWrap?.nativeElement
      if (!canvas || !wrap) return
      const existingDrawing = this.images.find(image => image.id === 'drawing')
      this.drawingBackground = this.drawingBackgroundFromImage(existingDrawing)
      const rect = wrap.getBoundingClientRect()
      if (loadImage && existingDrawing?.dataUrl) {
        const image = new Image()
        image.onload = () => {
          const size = this.drawingCanvasSize(rect, image.naturalWidth, image.naturalHeight)
          canvas.width = size.width
          canvas.height = size.height
          const ctx = canvas.getContext('2d')
          if (!ctx) return
          ctx.clearRect(0, 0, canvas.width, canvas.height)
          ctx.imageSmoothingEnabled = false
          this.drawStoredDrawingImage(ctx, image)
          this.pushDrawingHistory()
        }
        image.src = existingDrawing.dataUrl
      } else {
        const size = this.drawingCanvasSize(rect)
        canvas.width = size.width
        canvas.height = size.height
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        this.pushDrawingHistory()
      }
      this.teardownDrawingResize()
      this.drawingResize = new ResizeObserver(() => this.zone.run(() => this.resizeDrawingCanvas()))
      this.drawingResize.observe(wrap)
    })
  }

  private resizeDrawingCanvas() {
    const canvas = this.drawingCanvas?.nativeElement
    const wrap = this.drawingWrap?.nativeElement
    if (!canvas || !wrap) return
    const dataUrl = canvas.toDataURL('image/png')
    const rect = wrap.getBoundingClientRect()
    const width = Math.max(canvas.width, Math.floor(rect.width), 640)
    const height = Math.max(canvas.height, Math.floor(rect.height), this.isDrawingFullscreen ? 520 : 360)
    if (canvas.width === width && canvas.height === height) return
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    const image = new Image()
    image.onload = () => {
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(image, 0, 0)
      this.updateDrawingSelectionStyle()
    }
    image.src = dataUrl
  }

  private drawingCanvasSize(rect: DOMRect, imageWidth = 0, imageHeight = 0) {
    return {
      width: Math.max(640, Math.floor(rect.width), imageWidth),
      height: Math.max(this.isDrawingFullscreen ? 520 : 360, Math.floor(rect.height), imageHeight)
    }
  }

  private teardownDrawingResize() {
    this.drawingResize?.disconnect()
    this.drawingResize = undefined
  }

  drawingPointerDown(event: PointerEvent) {
    this.activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (this.activePointers.size > 1) {
      if (this.isDrawing) {
        this.isDrawing = false
        this.restoreDrawingHistory()
      }
      this.isPanning = true
      this.setupPinchState()
      return
    }

    if (this.isPanning) return

    // If a resize handle already captured this pointer, don't steal it.
    if (this.movingSelection?.handle) return
    this.drawingOpenToolMenu = undefined;
    this.showDrawingBackgroundMenu = false;
    this.showDrawingEraserMenu = false;
    this.showDrawingMoreMenu = false;
    const canvas = this.drawingCanvas?.nativeElement
    if (!canvas) return
    event.preventDefault()
    try { canvas.setPointerCapture(event.pointerId) } catch {}
    const point = this.drawingPoint(event)
    if (this.drawingTool === 'select') {
      this.startDrawingSelection(point)
      return
    }
    this.isDrawing = true; this.drawingDirty = true
    this.drawingLastPoint = point
  }

  private setupPinchState() {
    const pointers = Array.from(this.activePointers.values())
    this.initialPinchDistance = this.getDistance(pointers[0], pointers[1])
    this.initialPinchScale = this.drawingTransform.scale
    this.initialPinchMidpoint = this.getMidpoint(pointers[0], pointers[1])
    this.initialPinchTranslate = { x: this.drawingTransform.x, y: this.drawingTransform.y }
  }

  private handlePinchMove() {
    const pointers = Array.from(this.activePointers.values())
    const currentDistance = this.getDistance(pointers[0], pointers[1])
    const currentMidpoint = this.getMidpoint(pointers[0], pointers[1])

    if (this.initialPinchDistance && this.initialPinchScale !== undefined && this.initialPinchMidpoint) {
      const deltaScale = currentDistance / this.initialPinchDistance
      let newScale = this.initialPinchScale * deltaScale
      newScale = Math.max(0.5, Math.min(newScale, 5))

      // Calculate how much we actually scaled relative to the initial pinch start
      const actualDeltaScale = newScale / this.initialPinchScale

      // Zoom toward the midpoint:
      // The new position is the current finger midpoint minus the scaled distance from the initial midpoint to the original top-left
      const newX = currentMidpoint.x - (this.initialPinchMidpoint.x - this.initialPinchTranslate!.x) * actualDeltaScale
      const newY = currentMidpoint.y - (this.initialPinchMidpoint.y - this.initialPinchTranslate!.y) * actualDeltaScale

      this.drawingTransform = {
        scale: newScale,
        x: newX,
        y: newY
      }
    }
  }

  private getDistance(p1: { x: number, y: number }, p2: { x: number, y: number }) {
    return Math.sqrt(Math.pow(p2.x - p1.x, 2) + Math.pow(p2.y - p1.y, 2))
  }

  private getMidpoint(p1: { x: number, y: number }, p2: { x: number, y: number }) {
    return { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }
  }

  drawingPointerMove(event: PointerEvent) {
    this.activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (this.activePointers.size === 2) {
      this.handlePinchMove()
      return
    }

    if (this.isPanning) return

    if (this.drawingTool === 'select') {
      this.updateDrawingSelection(this.drawingPoint(event))
      return
    }
    if (!this.isDrawing || !this.drawingLastPoint) return
    const point = this.drawingPoint(event)
    const ctx = this.drawingCanvas?.nativeElement.getContext('2d')
    if (!ctx) return
    const tool = this.drawingTool
    const options = tool === 'marker' ? this.drawingToolOptions.marker : tool === 'highlighter' ? this.drawingToolOptions.highlighter : this.drawingToolOptions.pen
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over'
    ctx.globalAlpha = tool === 'highlighter' ? 0.35 : 1
    ctx.strokeStyle = options.color
    ctx.lineWidth = tool === 'eraser' ? 24 : options.size
    ctx.beginPath()
    ctx.moveTo(this.drawingLastPoint.x, this.drawingLastPoint.y)
    ctx.lineTo(point.x, point.y)
    ctx.stroke()
    ctx.restore()
    this.drawingLastPoint = point
  }

  drawingPointerUp(event: PointerEvent) {
    this.activePointers.delete(event.pointerId)
    if (this.activePointers.size === 0) {
      this.isPanning = false
    }

    if (this.drawingTool === 'select') {
      this.finishDrawingSelection()
      if (event.target && (event.target as HTMLElement).releasePointerCapture) { (event.target as HTMLElement).releasePointerCapture(event.pointerId) } else { this.drawingCanvas?.nativeElement.releasePointerCapture(event.pointerId) }
      return
    }
    if (!this.isDrawing) return
    this.isDrawing = false
    this.drawingLastPoint = undefined
    this.drawingCanvas?.nativeElement.releasePointerCapture(event.pointerId)
    this.syncDrawingImage(this.pushDrawingHistory())
    this.queueCoEditAutosave()
  }

  startDrawingResize(handle: string, event: PointerEvent) {
    try {
      event.stopPropagation();
      event.preventDefault();
      const ctx = this.drawingCanvas?.nativeElement.getContext('2d');
      if (!ctx || !this.drawingSelection) return;
      const rect = this.normalizeSelection(this.drawingSelection);
      if (rect.w < 1 || rect.h < 1) return;

      const image = ctx.getImageData(rect.x, rect.y, rect.w, rect.h);
      ctx.clearRect(rect.x, rect.y, rect.w, rect.h);
      
      const offscreen = document.createElement('canvas');
      offscreen.width = rect.w;
      offscreen.height = rect.h;
      offscreen.getContext('2d')?.putImageData(image, 0, 0);

      const point = this.drawingPoint(event);
      this.movingSelection = {
        canvas: offscreen,
        offset: { x: point.x - rect.x, y: point.y - rect.y },
        lastRect: rect,
        handle,
        aspectRatio: rect.w / rect.h,
        fixedPoint: {
          x: handle.includes('e') ? rect.x : rect.x + rect.w,
          y: handle.includes('s') ? rect.y : rect.y + rect.h
        }
      };
      this.isDrawing = true; this.drawingDirty = true;
      if (event.target && (event.target as HTMLElement).setPointerCapture) {
        (event.target as HTMLElement).setPointerCapture(event.pointerId);
      }
    } catch (e) {
      console.error(e);
    }
  }

  private startDrawingSelection(point: DrawingPoint) {
    try {
      const existing = this.drawingSelection
      if (existing && this.pointInSelection(point, existing)) {
        const ctx = this.drawingCanvas?.nativeElement.getContext('2d')
        if (!ctx) return
        const rect = this.normalizeSelection(existing)
        if (rect.w < 1 || rect.h < 1) return;
        const image = ctx.getImageData(rect.x, rect.y, rect.w, rect.h)
        ctx.clearRect(rect.x, rect.y, rect.w, rect.h)
        
        const offscreen = document.createElement('canvas');
        offscreen.width = rect.w;
        offscreen.height = rect.h;
        offscreen.getContext('2d')?.putImageData(image, 0, 0);

        this.movingSelection = {
          canvas: offscreen,
          offset: { x: point.x - rect.x, y: point.y - rect.y },
          lastRect: rect
        }
        this.isDrawing = true; this.drawingDirty = true
        return
      }
      this.clearDrawingSelection()
      this.drawingSelectionStart = point
      this.drawingSelection = { x: point.x, y: point.y, w: 0, h: 0 }
      this.updateDrawingSelectionStyle()
      this.isDrawing = true; this.drawingDirty = true
    } catch (e) {
      console.error(e);
    }
  }

  private updateDrawingSelection(point: DrawingPoint) {
    try {
      if (!this.isDrawing) return
      if (this.movingSelection) {
        const ctx = this.drawingCanvas?.nativeElement.getContext('2d')
        if (!ctx) return
        
        let next = { ...this.movingSelection.lastRect };

        if (this.movingSelection.handle) {
          const handle = this.movingSelection.handle;
          const ar = this.movingSelection.aspectRatio || 1;
          const fixedX = this.movingSelection.fixedPoint!.x;
          const fixedY = this.movingSelection.fixedPoint!.y;

          let rawW = Math.abs(point.x - fixedX);
          let rawH = Math.abs(point.y - fixedY);

          let newW, newH;
          if (rawW / ar > rawH) {
            newW = rawW; newH = rawW / ar;
          } else {
            newH = rawH; newW = rawH * ar;
          }

          if (newW < 4 || newH < 4) { newW = 4; newH = 4 / ar; }

          next.w = newW; next.h = newH;
          next.x = handle.includes('e') ? fixedX : fixedX - newW;
          next.y = handle.includes('s') ? fixedY : fixedY - newH;
        } else {
          next.x = Math.round(point.x - this.movingSelection.offset.x);
          next.y = Math.round(point.y - this.movingSelection.offset.y);
        }

        ctx.clearRect(this.movingSelection.lastRect.x - 2, this.movingSelection.lastRect.y - 2, this.movingSelection.lastRect.w + 4, this.movingSelection.lastRect.h + 4)
        if (next.w > 0 && next.h > 0) {
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(this.movingSelection.canvas, next.x, next.y, next.w, next.h)
        }
        this.movingSelection.lastRect = next
        this.drawingSelection = next
        this.updateDrawingSelectionStyle()
        return
      }
      if (!this.drawingSelectionStart) return
      this.drawingSelection = {
        x: this.drawingSelectionStart.x,
        y: this.drawingSelectionStart.y,
        w: point.x - this.drawingSelectionStart.x,
        h: point.y - this.drawingSelectionStart.y
      }
      this.updateDrawingSelectionStyle()
    } catch (e) {
      console.error(e);
    }
  }

  private finishDrawingSelection() {
    if (!this.isDrawing) return
    this.isDrawing = false
    this.drawingSelectionStart = undefined
    if (this.movingSelection) {
      this.movingSelection = undefined
      this.syncDrawingImage(this.pushDrawingHistory())
      this.queueCoEditAutosave()
      return
    }
    if (!this.drawingSelection || Math.abs(this.drawingSelection.w) < 4 || Math.abs(this.drawingSelection.h) < 4) {
      this.clearDrawingSelection()
      return
    }
    this.drawingSelection = this.normalizeSelection(this.drawingSelection)
    this.updateDrawingSelectionStyle()
  }

  private normalizeSelection(selection: DrawingSelection): DrawingSelection {
    return {
      x: Math.round(selection.w < 0 ? selection.x + selection.w : selection.x),
      y: Math.round(selection.h < 0 ? selection.y + selection.h : selection.y),
      w: Math.round(Math.abs(selection.w)),
      h: Math.round(Math.abs(selection.h))
    }
  }

  private pointInSelection(point: DrawingPoint, selection: DrawingSelection) {
    const rect = this.normalizeSelection(selection)
    return point.x >= rect.x && point.x <= rect.x + rect.w && point.y >= rect.y && point.y <= rect.y + rect.h
  }

  private updateDrawingSelectionStyle() {
    const canvas = this.drawingCanvas?.nativeElement
    if (!canvas || !this.drawingSelection) {
      this.drawingSelectionStyle = {}
      return
    }
    const rect = this.normalizeSelection(this.drawingSelection)
    this.drawingSelectionStyle = {
      left: `${rect.x / canvas.width * 100}%`,
      top: `${rect.y / canvas.height * 100}%`,
      width: `${rect.w / canvas.width * 100}%`,
      height: `${rect.h / canvas.height * 100}%`
    }
  }

  clearDrawingSelection() {
    this.drawingSelection = undefined
    this.drawingSelectionStyle = {}
    this.drawingSelectionStart = undefined
    this.movingSelection = undefined
  }

  private drawingPoint(event: PointerEvent) {
    const canvas = this.drawingCanvas!.nativeElement
    const rect = canvas.getBoundingClientRect()
    return {
      x: (event.clientX - rect.left) * (canvas.width / rect.width),
      y: (event.clientY - rect.top) * (canvas.height / rect.height)
    }
  }

  /** Snapshots the canvas once; the same encoding feeds the history and the note image. */
  private pushDrawingHistory() {
    const canvas = this.drawingCanvas?.nativeElement
    if (!canvas) return undefined
    const dataUrl = canvas.toDataURL('image/png')
    this.drawingHistory.push(dataUrl)
    return dataUrl
  }

  undoDrawing() {
    this.stepDrawingHistory(this.drawingHistory.undo())
  }

  redoDrawing() {
    this.stepDrawingHistory(this.drawingHistory.redo())
  }

  private stepDrawingHistory(dataUrl: string | undefined) {
    if (!dataUrl) return
    this.restoreDrawingHistory(dataUrl)
    // The snapshot is exactly the canvas content, so no re-encoding is needed.
    this.syncDrawingImage(dataUrl)
    this.queueCoEditAutosave()
  }

  private restoreDrawingHistory(dataUrl = this.drawingHistory.current) {
    const canvas = this.drawingCanvas?.nativeElement
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !dataUrl) return
    const image = new Image()
    image.onload = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(image, 0, 0)
    }
    image.src = dataUrl
  }

  toggleDrawingFullscreen() {
    this.syncDrawingImage()
    this.isDrawingFullscreen = !this.isDrawingFullscreen
    this.setupDrawingCanvas()
  }

  newDrawing() {
    this.clearDrawingCanvas()
    this.showDrawingMoreMenu = false
    this.queueCoEditAutosave()
  }

  deleteCurrentDrawing() {
    this.clearDrawingCanvas()
    this.images = this.images.filter(image => image.id !== 'drawing')
    this.showDrawingMoreMenu = false
    this.queueCoEditAutosave()
  }

  private clearDrawingCanvas() {
    const canvas = this.drawingCanvas?.nativeElement
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    this.clearDrawingSelection()
    this.syncDrawingImage(this.pushDrawingHistory())
  }

  clearDrawingPage() {
    this.clearDrawingCanvas()
    this.showDrawingEraserMenu = false
  }

  exportDrawing() {
    const canvas = this.drawingCanvas?.nativeElement
    if (!canvas) return
    const dataUrl = this.drawingDataUrl(true)
    const link = document.createElement('a')
    link.download = 'keeparr-drawing.png'
    link.href = dataUrl
    link.click()
    this.showDrawingMoreMenu = false
  }

  /** Re-encode only a canvas that changed, or one whose image was never encoded (a new drawing note). */
  private drawingNeedsEncoding() {
    return this.drawingDirty || !this.images.some(image => image.id === 'drawing')
  }

  private syncDrawingImage(encoded?: string) {
    const canvas = this.drawingCanvas?.nativeElement
    if (!canvas) return
    const dataUrl = encoded ?? this.drawingDataUrl()
    this.drawingDirty = false
    const drawing = { id: 'drawing', dataUrl, name: `Drawing|bg:${this.drawingBackground}`, placement: 'top' as const }
    const index = this.images.findIndex(image => image.id === 'drawing')
    if (index >= 0) this.images[index] = drawing
    else this.images = [drawing, ...this.images]
  }

  selectDrawingTool(tool: DrawingTool) {
    if (tool !== 'select') this.clearDrawingSelection()
    this.drawingTool = tool
    this.showDrawingEraserMenu = false
    if (tool === 'eraser') {
      this.drawingOpenToolMenu = undefined
      return
    }
    if (tool === 'select') this.drawingOpenToolMenu = undefined
  }

  toggleDrawingToolMenu(tool: 'pen' | 'marker' | 'highlighter', event: Event) {
    event.stopPropagation()
    this.selectDrawingTool(tool)
    this.drawingOpenToolMenu = this.drawingOpenToolMenu === tool ? undefined : tool
    this.showDrawingBackgroundMenu = false
    this.showDrawingMoreMenu = false
    this.showDrawingEraserMenu = false
  }

  setDrawingToolColor(tool: 'pen' | 'marker' | 'highlighter', color: string) {
    this.drawingToolOptions[tool].color = color
    this.drawingTool = tool
    this.drawingOpenToolMenu = undefined
  }

  setDrawingToolSize(tool: 'pen' | 'marker' | 'highlighter', size: number) {
    this.drawingToolOptions[tool].size = size
    this.drawingTool = tool
    this.drawingOpenToolMenu = undefined
  }

  drawingToolColor(tool: 'pen' | 'marker' | 'highlighter') {
    return this.drawingToolOptions[tool].color
  }

  drawingToolSize(tool: 'pen' | 'marker' | 'highlighter') {
    return this.drawingToolOptions[tool].size
  }

  toggleEraserMenu(event: Event) {
    event.stopPropagation()
    this.selectDrawingTool('eraser')
    this.showDrawingEraserMenu = !this.showDrawingEraserMenu
    this.drawingOpenToolMenu = undefined
    this.showDrawingBackgroundMenu = false
    this.showDrawingMoreMenu = false
  }

  setDrawingBackground(background: 'square' | 'dots' | 'rules' | 'none') {
    this.drawingBackground = background
    this.showDrawingBackgroundMenu = false
    this.syncDrawingImage()
    this.queueCoEditAutosave()
  }

  private drawingBackgroundFromImage(image?: NoteImageI) {
    const match = image?.name?.match(/\|bg:(square|dots|rules|none)$/)
    return (match?.[1] as 'square' | 'dots' | 'rules' | 'none' | undefined) || this.drawingBackground || 'none'
  }

  private drawStoredDrawingImage(ctx: CanvasRenderingContext2D, image: HTMLImageElement) {
    const canvas = ctx.canvas
    const temp = document.createElement('canvas')
    temp.width = image.naturalWidth
    temp.height = image.naturalHeight
    const tempCtx = temp.getContext('2d')!
    tempCtx.drawImage(image, 0, 0)
    const imageData = tempCtx.getImageData(0, 0, temp.width, temp.height)
    const data = imageData.data
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 248 && data[i + 1] > 248 && data[i + 2] > 248) data[i + 3] = 0
    }
    tempCtx.putImageData(imageData, 0, 0)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(temp, 0, 0)
  }

  private drawingDataUrl(withWhiteBackground = false) {
    const canvas = this.drawingCanvas!.nativeElement
    if (!withWhiteBackground) return canvas.toDataURL('image/png')
    const output = document.createElement('canvas')
    output.width = canvas.width
    output.height = canvas.height
    const ctx = output.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, output.width, output.height)
    ctx.drawImage(canvas, 0, 0)
    return output.toDataURL('image/png')
  }

  cboxDrag(event: DragEvent) {
    this.moveCboxDragImage(event)
  }

  cboxDragOver(id: number, isDone: boolean, event: DragEvent) {
    if (this.draggedCboxId === undefined) return
    const draggedCb = this.checkBoxes.find(cb => cb.id === this.draggedCboxId)
    if (!draggedCb || !this.cboxSectionMatches(draggedCb, isDone)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    this.moveCboxDragImage(event)
    this.reorderCboxAround(id, isDone, event.clientY)
  }

  cboxTouchStart(id: number, isDone: boolean, event: TouchEvent) {
    if (event.cancelable) event.preventDefault()
    event.stopPropagation()
    const touch = event.touches[0]
    if (!touch) return
    this.cboxTouchStartX = touch.clientX
    this.cboxTouchStartY = touch.clientY
    this.cboxTouchIsDone = isDone
    this.cboxTouchDragging = false
    this.cboxTouchIndentHandled = false
    this.cboxDragOrderChanged = false
    if (this.cboxTouchTimer) clearTimeout(this.cboxTouchTimer)
    this.cboxTouchTimer = setTimeout(() => {
      this.draggedCboxId = id
      this.dragReadyCboxId = id
      this.cboxTouchDragging = true
      this.cboxTouchStartIndent = this.checkboxIndentLevel(this.checkBoxes.find(cb => cb.id === id))
      const row = document.querySelector<HTMLElement>(`[data-cbox-row-id="${id}"]`)
      if (row) {
        this.createCboxDragImage(row, this.cboxTouchStartX, this.cboxTouchStartY)
        this.moveCboxDragImageToPoint(this.cboxTouchStartX, this.cboxTouchStartY)
      }
      try { (navigator as any).vibrate?.(10) } catch {}
    }, 240)
  }

  cboxTouchMove(event: TouchEvent) {
    const touch = event.touches[0]
    if (!touch) return
    const rawDx = touch.clientX - this.cboxTouchStartX
    const rawDy = touch.clientY - this.cboxTouchStartY
    const dx = Math.abs(rawDx)
    const dy = Math.abs(rawDy)

    if (!this.cboxTouchDragging) {
      if ((dx > 14 || dy > 14) && this.cboxTouchTimer) {
        clearTimeout(this.cboxTouchTimer)
        this.cboxTouchTimer = undefined
      }
      return
    }

    event.preventDefault()
    event.stopPropagation()
    this.moveCboxDragImageToPoint(touch.clientX, touch.clientY)
    if (this.applyCboxIndentFromTouch(rawDx, rawDy)) return
    const row = document.elementFromPoint(touch.clientX, touch.clientY)?.closest('[data-cbox-row-id]') as HTMLElement | null
    const id = Number(row?.dataset['cboxRowId'])
    if (Number.isNaN(id)) return
    this.reorderCboxAround(id, this.cboxTouchIsDone, touch.clientY)
  }

  cboxTouchEnd() {
    if (this.cboxTouchTimer) {
      clearTimeout(this.cboxTouchTimer)
      this.cboxTouchTimer = undefined
    }
    if (this.cboxTouchDragging) this.persistCboxDragOrder()
    this.clearCboxDragState()
    this.cboxTouchDragging = false
  }

  private reorderCboxAround(id: number, isDone: boolean, clientY: number) {
    if (this.draggedCboxId === undefined) return
    const draggedCb = this.checkBoxes.find(cb => cb.id === this.draggedCboxId)
    if (!draggedCb || !this.cboxSectionMatches(draggedCb, isDone)) return
    if (id === this.draggedCboxId) return

    const row = document.querySelector<HTMLElement>(`[data-cbox-row-id="${id}"]`)
    if (!row) return
    const rect = row.getBoundingClientRect()
    const placement: 'before' | 'after' = clientY < rect.top + rect.height / 2 ? 'before' : 'after'

    const fromIdx = this.checkBoxes.indexOf(draggedCb)
    const targetIdx = this.checkBoxes.findIndex(cb => cb.id === id)
    if (fromIdx < 0 || targetIdx < 0) return

    // Cheap early-out: figure out the destination index without touching the
    // array, and bail if it'd be a no-op. dragover fires dozens of times per
    // second even when the cursor hasn't crossed a row midpoint, so doing
    // the splice + Angular change detection + FLIP-style row animations on
    // every event is what was causing the lag.
    const insertBeforeIdx = placement === 'after' ? targetIdx + 1 : targetIdx
    const adjustedInsertIdx = insertBeforeIdx > fromIdx ? insertBeforeIdx - 1 : insertBeforeIdx
    if (adjustedInsertIdx === fromIdx) return

    const previousRects = this.getCboxRowRects(isDone)
    const [moved] = this.checkBoxes.splice(fromIdx, 1)
    this.checkBoxes.splice(adjustedInsertIdx, 0, moved)
    this.checkBoxes = normalizeIndentLevels(this.checkBoxes)
    this.checkBoxes = [...this.checkBoxes]
    this.animateCboxRows(previousRects, this.draggedCboxId)
    this.cboxDragOrderChanged = true
  }

  cboxDrop(id: number, isDone: boolean, event: DragEvent) {
    event.preventDefault()
    event.stopPropagation()
    if (this.draggedCboxId === undefined) return
    const draggedCb = this.checkBoxes.find(cb => cb.id === this.draggedCboxId)
    if (!draggedCb || !this.cboxSectionMatches(draggedCb, isDone)) return
    this.persistCboxDragOrder()
    this.clearCboxDragState()
  }

  cboxDragEnd() {
    this.persistCboxDragOrder()
    this.clearCboxDragState()
  }

  private persistCboxDragOrder() {
    if (!this.cboxDragOrderChanged) return
    this.pushCboxHistorySnapshot()
    if (!this.isEditing || !this.noteToEdit.id) return
    this.noteToEdit.checkBoxes = this.checkBoxes
    this.saveBaselineSnapshot = this.noteSaveSnapshot({ ...this.noteToEdit, checkBoxes: this.checkBoxes })
    this.notesService.updateKey({ checkBoxes: this.checkBoxes }, this.noteToEdit.id)
  }

  private clearCboxDragState() {
    if (this.cboxTouchTimer) {
      clearTimeout(this.cboxTouchTimer)
      this.cboxTouchTimer = undefined
    }
    this.draggedCboxId = undefined
    this.dragReadyCboxId = undefined
    this.cboxDragOrderChanged = false
    this.cboxTouchIndentHandled = false
    this.cboxTouchStartIndent = 0
    this.cboxDragImage?.remove()
    this.cboxDragImage = undefined
  }

  private createCboxDragImage(row: HTMLElement, clientX: number, clientY: number) {
    this.cboxDragImage?.remove()
    const rect = row.getBoundingClientRect()
    const dragImage = row.cloneNode(true) as HTMLElement
    dragImage.classList.add('cbox-drag-image')
    dragImage.removeAttribute('data-cbox-row-id')
    dragImage.style.width = `${rect.width}px`
    dragImage.style.transform = `translate(${rect.left}px, ${rect.top}px)`
    document.body.appendChild(dragImage)
    this.cboxDragImage = dragImage
    this.cboxDragImageOffset = { x: clientX - rect.left, y: clientY - rect.top }
  }

  private moveCboxDragImage(event: DragEvent) {
    if (!this.cboxDragImage || (event.clientX === 0 && event.clientY === 0)) return
    this.moveCboxDragImageToPoint(event.clientX, event.clientY)
  }

  private moveCboxDragImageToPoint(clientX: number, clientY: number) {
    if (!this.cboxDragImage) return
    this.cboxDragImage.style.transform = `translate(${clientX - this.cboxDragImageOffset.x}px, ${clientY - this.cboxDragImageOffset.y}px)`
  }

  private getTransparentDragImage() {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    return canvas
  }

  private getCboxRowRects(isDone: boolean) {
    const rects = new Map<number, DOMRect>()
    document.querySelectorAll<HTMLElement>('[data-cbox-row-id]').forEach(row => {
      const id = Number(row.dataset['cboxRowId'])
      const cb = this.checkBoxes.find(item => item.id === id)
      if (cb && this.cboxSectionMatches(cb, isDone)) rects.set(id, row.getBoundingClientRect())
    })
    return rects
  }

  private animateCboxRows(previousRects: Map<number, DOMRect>, draggedId: number) {
    this.cd.detectChanges()
    if (prefersReducedMotion()) return
    requestAnimationFrame(() => {
      document.querySelectorAll<HTMLElement>('[data-cbox-row-id]').forEach(row => {
        const id = Number(row.dataset['cboxRowId'])
        if (id === draggedId) return

        const previousRect = previousRects.get(id)
        if (!previousRect) return

        const nextRect = row.getBoundingClientRect()
        const deltaY = previousRect.top - nextRect.top
        if (!deltaY) return

        // Cancel any in-flight FLIP animation on this row so successive
        // reorders during a fast drag don't queue overlapping animations
        // (which is what made the drag feel laggy).
        for (const anim of row.getAnimations()) {
          if ((anim as any).id === 'cbox-flip') anim.cancel()
        }
        const animation = row.animate(
          [
            { transform: `translateY(${deltaY}px)` },
            { transform: 'translateY(0)' }
          ],
          {
            duration: 140,
            easing: 'cubic-bezier(0.2, 0, 0, 1)'
          }
        )
        ;(animation as any).id = 'cbox-flip'
      })
    })
  }

  cboxTools(id: number) {
    let actions = {
      remove: () => {
        this.syncCboxDomIntoModel()
        const i = this.checkBoxes.findIndex(x => x.id === id)
        if (i < 0) return
        this.checkBoxes.splice(i, 1)
        this.cboxSuggestionEligibleIds.delete(id)
        this.cboxSuggestionDraftValues.delete(id)
        this.dismissedCboxSuggestionIds.delete(id)
        if (this.activeCboxSuggestionRowId === id) this.activeCboxSuggestionRowId = undefined
        this.inputLength.next({ ...this.inputLength.value, cb: this.checkBoxes.length })
        this.pushCboxHistorySnapshot()
        this.queueCoEditAutosave()
      },
      check: () => {
        if (!this.toggleCboxDoneWithChildren(id)) return
        this.pushCboxHistorySnapshot()
        this.queueCoEditAutosave()
      },
      update: (el: HTMLDivElement) => {
        const i = this.checkBoxes.findIndex(x => x.id === id)
        if (i < 0) return
        let elValue = el?.innerHTML
        this.checkBoxes[i].data = elValue
        this.queueCoEditAutosave()
      }
    }
    return actions
  }

  toggleCboxDone(id: number, event?: Event) {
    event?.preventDefault()
    event?.stopPropagation()
    if (event?.type === 'touchend') {
      this.lastCboxTouchToggleAt = Date.now()
    } else if (Date.now() - this.lastCboxTouchToggleAt < 700) {
      return
    }
    if (!this.checkBoxes.some(cb => cb.id === id)) return
    this.cboxTools(id).check()
    this.noteToEdit.checkBoxes = this.checkBoxes
    this.cd.detectChanges()
  }

  //? isEditing  -----------------------------------------------------------

  innerData(note: NoteI) {
    this.notePhClick()
    this.loadNoteIntoEditor(note)
  }

  private loadNoteIntoEditor(note: NoteI) {
    this.images = (note.images || []).map(image => ({ ...image, dataUrl: this.auth.authenticatedImageUrl(image.dataUrl) }))
    this.attachments = note.attachments || []
    this.isDrawingNote = this.images.some(image => image.id === 'drawing')
    this.notePin.nativeElement.dataset['pinned'] = String(note.pinned)
    this.noteColor = note.bgColor || ''
    this.noteBgImage = note.bgImage || ''
    this.applyNoteSurface()
    this.drawingDirty = false
    this.cboxSuggestionEligibleIds.clear()
    this.cboxSuggestionDraftValues.clear()
    this.dismissedCboxSuggestionIds.clear()
    this.activeCboxSuggestionRowId = undefined
    this.checkBoxes = this.normalizeCheckBoxes(note.checkBoxes || [])
    this.loadCompletedChecklistCollapseState(note)
    this.resetCboxHistory()
    this.isArchived = note.archived
    this.isTrashed = note.trashed
    this.binderName = note.binder || ''
    this.saveBaselineSnapshot = this.noteSaveSnapshot(note)
    //
    this.inputLength.next({ title: note.noteTitle.length, body: (note.noteBody ? note.noteBody?.length : 0) + this.images.length + this.attachments.length, cb: note.checkBoxes?.length! })
    note.labels.forEach(noteLabel => {
      let label = this.labels.find(x => x.name === noteLabel.name)
      if (label) label.added = noteLabel.added
    })
    this.labelsDirty = false
    this.applyNoteToEditor(note, { preserveCaret: false })
    if (this.isDrawingNote) this.setupDrawingCanvas()
  }

  /**
   * Shows a note's text content. Order matters: the mode flags (hybrid, checklist) decide which templates exist, so they
   * are set and rendered first; writing the title or body before that lands in elements the template is about to replace
   * and the next save would read an empty body. Shared by opening a note and by incoming remote versions.
   */
  private applyNoteToEditor(note: NoteI, options: { preserveCaret: boolean }) {
    // Latch hybrid BEFORE flipping isCbox so the noteBody element exists after change detection.
    this.isHybridNote = !!note.isCbox && this.hasMeaningfulBody(note.noteBody)
    this.isCbox.next(note.isCbox)
    this.cd.detectChanges()

    // A drawing note has no title editor: its title stays the note's own (see editorTitleHtml).
    const title = this.noteTitle?.nativeElement
    if (title && !this.isDrawingNote) {
      if (!options.preserveCaret) title.innerHTML = note.noteTitle
      else if (title.innerHTML !== note.noteTitle) this.updateHtmlWithCursorPreservation(title, note.noteTitle)
    }

    const body = this.noteBody?.nativeElement
    const nextBody = note.noteBody !== undefined || !options.preserveCaret ? this.decorateLinksForEditor(note.noteBody || '') : undefined
    if (body && nextBody !== undefined && (!options.preserveCaret || body.innerHTML !== nextBody)) {
      if (options.preserveCaret) this.updateHtmlWithCursorPreservation(body, nextBody)
      else body.innerHTML = nextBody
      // The replaced markup lacks the delete buttons and link previews the editor attaches after loading a note.
      this.hydrateEditorLinkPreviews()
      this.hydrateInlineImageButtons()
    } else if (!options.preserveCaret) {
      this.hydrateEditorLinkPreviews()
      this.hydrateInlineImageButtons()
    }
    // The placeholders ("Title", "Take a note") follow the text just written.
    if (!options.preserveCaret) this.cd.detectChanges()
  }

  //? tooltip  -----------------------------------------------------------

  openTooltip(button: HTMLElement, tooltipEl: HTMLDivElement) {
    this.Shared.createTooltip(button, tooltipEl)
  }

  async openCollaboratorMenu(button: HTMLDivElement, tooltipEl: HTMLDivElement) {
    this.collaboratorError = ''
    if (this.isEditing && this.noteToEdit.id) {
      this.Shared.note.id = this.noteToEdit.id
      this.collaboratorUsers = []
      this.selectedCollaboratorIds = (this.noteToEdit.collaborators || []).map(user => user.id)
    } else if (!navigator.onLine) {
      this.collaboratorUsers = []
      this.collaboratorError = 'Connect to the server before choosing collaborators for a new note.'
    }
    this.Shared.createTooltip(button, tooltipEl)

    try {
      if (navigator.onLine) this.collaboratorUsers = await this.Shared.note.db.listShareUsers()
      if (this.isEditing && this.canManageCollaborators()) {
        const collaborators = await this.notesService.getCollaborators(this.noteToEdit.id!)
        this.selectedCollaboratorIds = collaborators.map(user => user.id)
      }
    } catch (error: any) {
      this.collaboratorError = error?.error?.error || 'Could not load sharing options.'
    }
  }

  canManageCollaborators() {
    return !!this.noteToEdit.id && this.noteToEdit.ownerUserId === this.auth.currentUser?.id
  }

  canSelectDraftCollaborators() {
    return !this.isEditing
  }

  canSelectCollaborator(userId: number) {
    if (this.isNoteOwner(userId)) return false
    return this.canSelectDraftCollaborators() || this.canManageCollaborators()
  }

  isNoteOwner(userId: number) {
    return !!this.noteToEdit.ownerUserId && this.noteToEdit.ownerUserId === userId
  }

  isCollaboratorSelected(userId: number) {
    return this.selectedCollaboratorIds.includes(userId)
  }

  async toggleCollaborator(userId: number) {
    if (!this.canSelectCollaborator(userId)) return
    const previousSelectedIds = [...this.selectedCollaboratorIds]
    if (this.isCollaboratorSelected(userId)) {
      this.selectedCollaboratorIds = this.selectedCollaboratorIds.filter(id => id !== userId)
    } else {
      this.selectedCollaboratorIds = [...this.selectedCollaboratorIds, userId]
    }

    if (this.canSelectDraftCollaborators()) return

    this.isSavingCollaborators = true
    this.collaboratorError = ''
    try {
      const collaborators = await this.notesService.updateCollaborators(this.noteToEdit.id!, this.selectedCollaboratorIds)
      this.noteToEdit.collaborators = collaborators
      this.selectedCollaboratorIds = collaborators.map(user => user.id)
    } catch (error: any) {
      this.selectedCollaboratorIds = previousSelectedIds
      this.collaboratorError = error?.error?.error || 'Could not update collaborators.'
    } finally {
      this.isSavingCollaborators = false
    }
  }

  async saveCollaborators(tooltipEl: HTMLDivElement) {
    if (this.canSelectDraftCollaborators()) {
      this.Shared.closeTooltip(tooltipEl)
      return
    }
    if (!this.canManageCollaborators()) return
    this.isSavingCollaborators = true
    this.collaboratorError = ''
    try {
      const collaborators = await this.notesService.updateCollaborators(this.noteToEdit.id!, this.selectedCollaboratorIds)
      this.noteToEdit.collaborators = collaborators
      this.Shared.closeTooltip(tooltipEl)
    } catch (error: any) {
      this.collaboratorError = error?.error?.error || 'Could not save collaborators.'
    } finally {
      this.isSavingCollaborators = false
    }
  }

  private async applyPendingCollaborators(noteId: number, userIds: number[]) {
    const ids = [...new Set(userIds.filter(id => Number.isFinite(id) && id > 0))]
    if (!ids.length) return
    if (noteId <= 0) {
      this.collaboratorError = 'Note saved locally, but collaborators will need to be added after it syncs.'
      this.showCollaboratorSaveWarning()
      return
    }
    if (!navigator.onLine) {
      this.collaboratorError = 'Note saved, but collaborators could not be added while offline.'
      this.showCollaboratorSaveWarning()
      return
    }
    this.isSavingCollaborators = true
    this.collaboratorError = ''
    try {
      await this.notesService.updateCollaborators(noteId, ids)
      this.selectedCollaboratorIds = []
    } catch (error: any) {
      this.collaboratorError = error?.error?.error || 'Note saved, but collaborators could not be added.'
      this.showCollaboratorSaveWarning()
    } finally {
      this.isSavingCollaborators = false
    }
  }

  private showCollaboratorSaveWarning() {
    try {
      Snackbar?.show({
        pos: 'bottom-left',
        text: this.collaboratorError || 'Note saved, but collaborators could not be added.',
        duration: 5000
      })
    } catch {}
  }

  async addLabelFromMenu(input: HTMLInputElement) {
    const name = input.value.trim()
    if (!name) return

    const existing = this.labels.find(label => label.name.toLowerCase() === name.toLowerCase())
    if (existing) {
      existing.added = true
      this.labelsDirty = true
      input.value = ''
      this.labelMenuError = ''
      return
    }

    try {
      const id = await this.Shared.label.db.add({ name })
      this.labels = [{ id, name, added: true }, ...this.labels]
      this.labelsDirty = true
      input.value = ''
      this.labelMenuError = ''
    } catch (error: any) {
      const matchingLabel = this.Shared.label.list.find(label => label.name.toLowerCase() === name.toLowerCase())
      if (matchingLabel) {
        this.labels = [{ ...matchingLabel, added: true }, ...this.labels]
        this.labelsDirty = true
        input.value = ''
        this.labelMenuError = ''
        return
      }
      this.labelMenuError = error?.status === 409 ? 'Label already exists' : 'Could not create label'
    }
  }

  toggleLabel(label: LabelI) {
    label.added = !label.added
    this.labelsDirty = true
  }

  async addBinderFromMenu(input: HTMLInputElement) {
    const name = input.value.trim()
    if (!name) return
    const existing = this.Shared.binder.list.find(binder => binder.name.toLowerCase() === name.toLowerCase())
    if (existing) {
      this.binderName = existing.name
      input.value = ''
      this.binderMenuError = ''
      return
    }
    try {
      await this.Shared.binder.db.add(name)
      this.binderName = name
      input.value = ''
      this.binderMenuError = ''
    } catch {
      this.binderMenuError = 'Could not create binder'
    }
  }

  selectBinder(name: string, tooltipEl?: HTMLDivElement) {
    this.binderName = String(name || '').trim()
    if (tooltipEl) this.Shared.closeTooltip(tooltipEl)
  }

  isSelectedBinder(name: string) {
    return (this.binderName || '') === (name || '')
  }

  isSharedNoteForCurrentUser() {
    const ownerId = this.noteToEdit?.ownerUserId
    const me = this.auth.currentUser?.id
    return !!(ownerId && me && ownerId !== me)
  }

  moreMenu(tooltipEl: HTMLDivElement) {
    let actions = {
      trash: () => {
        if (this.isEditing) {
          // Shared note: the viewer is not the owner. They can't delete it,
          // only unshare themselves from it. Mirrors notes.component's
          // moreMenu.trash so behaviour is consistent across views.
          if (this.isSharedNoteForCurrentUser()) {
            const ownerName = this.noteToEdit.ownerDisplayName || this.noteToEdit.ownerUsername || 'the owner'
            const ok = confirm(`This note belongs to ${ownerName}, so you can't delete it — only the owner can. Remove yourself from this shared note instead?`)
            if (!ok) return
            const userId = this.auth.currentUser?.id
            this.notesService.delete(this.noteToEdit.id!)
            this.Shared.snackBar({ action: 'left shared note', opposite: 'rejoined' }, { rejoin: true, userId } as any, this.noteToEdit.id!)
            this.Shared.closeModal.next(true)
            return
          }
          this.Shared.note.db.trash()
          this.Shared.closeModal.next(true)
        } else {
          this.isTrashed = true
          this.saveNote()
        }
      },
      clone: () => {
        this.saveNote()
      },
      toggleCbox: () => {
        this.toggleCbox()
      }
    }
    this.Shared.closeTooltip(tooltipEl)
    return actions
  }

  async lockCurrentNote(tooltipEl?: HTMLDivElement) {
    tooltipEl && this.Shared.closeTooltip(tooltipEl)
    if (!this.isEditing || !this.noteToEdit?.id || this.isSharedNoteForCurrentUser()) return
    const fields = await this.noteLock.createLockFields()
    if (!fields) return
    await this.notesService.updateKey(fields, this.noteToEdit.id)
    Object.assign(this.noteToEdit, fields)
    this.noteLock.markUnlocked(this.noteToEdit)
    this.saveBaselineSnapshot = this.noteSaveSnapshot(this.noteToEdit)
  }

  async changeCurrentNoteLock(tooltipEl?: HTMLDivElement) {
    tooltipEl && this.Shared.closeTooltip(tooltipEl)
    if (!this.isEditing || !this.noteToEdit?.id || this.isSharedNoteForCurrentUser()) return
    const fields = await this.noteLock.changeLockFields(this.noteToEdit)
    if (!fields) return
    await this.notesService.updateKey(fields, this.noteToEdit.id)
    Object.assign(this.noteToEdit, fields)
    this.noteLock.markUnlocked(this.noteToEdit)
    this.saveBaselineSnapshot = this.noteSaveSnapshot(this.noteToEdit)
  }

  async removeCurrentNoteLock(tooltipEl?: HTMLDivElement) {
    tooltipEl && this.Shared.closeTooltip(tooltipEl)
    if (!this.isEditing || !this.noteToEdit?.id || this.isSharedNoteForCurrentUser()) return
    const fields = await this.noteLock.removeLockFields(this.noteToEdit)
    if (!fields) return
    await this.notesService.updateKey(fields, this.noteToEdit.id)
    Object.assign(this.noteToEdit, fields)
    this.saveBaselineSnapshot = this.noteSaveSnapshot(this.noteToEdit)
  }

  relockCurrentNote(tooltipEl?: HTMLDivElement) {
    tooltipEl && this.Shared.closeTooltip(tooltipEl)
    if (!this.isEditing || !this.noteToEdit?.id || !this.noteToEdit.locked) return
    this.noteLock.clearUnlocked(this.noteToEdit)
    this.Shared.closeModal.next(true)
  }

  private currentRouteLabel() {
    const path = this.router.url.split('?')[0].split('#')[0]
    const match = path.match(/\/label\/([^/]+)/)
    if (!match) return ''
    try {
      return decodeURIComponent(match[1])
    } catch {
      return match[1]
    }
  }

  /**
   * Ticks the label of the page the note is being written on, the way binders
   * are already prefilled from the route just below. Without it a note created
   * from a label page is saved with no label at all, so it leaves the view the
   * moment it is saved.
   *
   * Names are compared exactly, because that is how the notes pipe decides
   * which notes a label page shows; a looser match here could tick a label
   * that still leaves the note filtered out.
   */
  private preselectRouteLabel() {
    const name = this.currentRouteLabel()
    if (!name) return
    const label = this.labels.find(candidate => candidate.name === name)
    if (label) label.added = true
  }

  private currentRouteBinder() {
    const path = this.router.url.split('?')[0].split('#')[0]
    const match = path.match(/\/binder\/([^/]+)/)
    if (!match) return ''
    try {
      return decodeURIComponent(match[1])
    } catch {
      return match[1]
    }
  }

  colorMenu = {
    // Picking a color clears the background image and the other way round, like the card menus.
    bgColor: (data: bgColors) => {
      this.noteColor = noteColorToHex(data)
      this.noteBgImage = ''
      this.applyNoteSurface()
      this.queueCoEditAutosave()
    },
    bgImage: (data: bgImages) => {
      this.noteBgImage = data ? (data.startsWith('url(') ? data : `url(${data})`) : ''
      this.applyNoteSurface()
      this.queueCoEditAutosave()
    }
  }

  /**
   * Publishes the stored color/image as the note-surface CSS variables. `.note-surface`
   * (styles.scss) picks the light or dark variant from the theme, so a theme change needs no
   * work here and the dark variant is never saved.
   */
  private applyNoteSurface() {
    const element = this.noteMain?.nativeElement
    this.hasBackgroundImage = !!noteBgImagePath(this.noteBgImage)
    if (!element) return
    for (const [name, value] of Object.entries(noteSurfaceVars(this.noteColor, this.noteBgImage))) {
      if (value) element.style.setProperty(name, value)
      else element.style.removeProperty(name)
    }
  }

  //?  -----------------------------------------------------------
  // cuz we don't have the spread operator in the template, we need to do this : 
  updateInputLength(type: InputLengthI) {
    if (type.title != undefined) this.inputLength.next({ ...this.inputLength.value, title: type.title })
    if (type.body != undefined) this.inputLength.next({ ...this.inputLength.value, body: type.body })
  }


  //? -----------------------------------------------------------

  saveNoteSubscription?: Subscription
  ngAfterViewInit() {
    document.addEventListener('selectionchange', this.textSelectionChangeHandler)
    window.addEventListener('resize', this.textSelectionRepositionHandler)
    document.addEventListener('scroll', this.textSelectionRepositionHandler, true)
    this.mobileComposerSubscription = this.Shared.openMobileComposer.subscribe(open => {
      if (open) this.openMobileComposer()
    })
    this.widgetCreateSubscription = this.Shared.widgetCreateRequested.subscribe(request => {
      this.openWidgetComposer(request)
    })
    this.closeMobileComposerSubscription = this.Shared.closeMobileComposer.subscribe(close => {
      if (close && this.mobileComposeMode && !this.isEditing) this.mobileBack()
    })
    if (this.isEditing) { this.saveNoteSubscription = this.Shared.saveNote.subscribe(x => { if (x) this.saveNote() }) }
    if (this.isEditing && this.noteToEdit.id) {
      this.notesService.joinNote(this.noteToEdit.id);
      this.coEditSubscription = this.notesService.activeEditors$.subscribe(data => {
        if (data && data.noteId === this.noteToEdit.id) {
          this.activeEditors = (data.editors || []).filter((e: any) => e.id !== this.auth.currentUser?.id);
        }
      });
      this.autoSaveSubscription = this.autoSaveSubject.pipe(debounceTime(550)).subscribe(() => {
        if (this.isSharedEditingNote()) {
          this.saveNote(false);
        }
      });
      this.notesListSubscription = this.notesService.notesList$.subscribe(notes => {
        if (!notes) return;
        const updatedNote = notes.find(n => n.id === this.noteToEdit.id);
        if (updatedNote) this.onNoteListChanged(updatedNote);
      });
    }
    //? ----------------------------------------------------------------
    this.isCbox.subscribe(value => {
      this.updateCheckboxMenuLabel()
    })
    //? ----------------------------------------------------------------
    this.inputLength.subscribe(x => {
      if ((x.title) || (x.body) || (x.cb)) {
        this.moreMenuEls.delete.disabled = false
        this.moreMenuEls.copy.disabled = false
      } else {
        this.moreMenuEls.delete.disabled = true
        this.moreMenuEls.copy.disabled = true
      }
    })
    if (this.isEditing) {
      this.innerData(this.noteToEdit)
      this.beginEditorSession()
    }
    document.addEventListener('visibilitychange', this.editorLifecycleFlush)
    window.addEventListener('pagehide', this.editorPageHideFlush)
    // Supplementary: the events above are the reliable signals on mobile.
    window.addEventListener('beforeunload', this.editorPageHideFlush)
    if (this.autoOpenImagePicker) {
      setTimeout(() => this.openImagePicker(), 0)
    }
  }

  ngOnInit(): void {
    if (this.isEditing && this.noteToEdit) {
      this.updateLastEditedTime();
      if (shouldUseFullscreenNoteEditor()) {
        this.mobileComposeMode = true;
        this.lockBodyScroll();
      }
    }
    this.bindKeyboardOffset();
    let previewsOn = this.preferences.value.richLinkPreviews;
    this.preferencesSubscription = this.preferences.preferences$.subscribe(() => {
      this.updateLastEditedTime();
      this.destroyTimePicker();
      // Only the link preview preference changes what the body contains.
      if (this.preferences.value.richLinkPreviews !== previewsOn) {
        previewsOn = this.preferences.value.richLinkPreviews;
        this.decorateCurrentBodyLinks();
      }
      this.cd.detectChanges();
    });
  }

  // Prevent the document body from rubber-banding/scrolling underneath the
  // mobile fullscreen compose modal — without this, scrolling the editor
  // content can hand touch events off to the body and cause the underlying
  // notes grid to peek-and-bounce behind the open editor.
  private bodyScrollLocked = false;
  private lockedBodyScrollY = 0;
  private lockBodyScroll() {
    if (this.bodyScrollLocked) return;
    this.bodyScrollLocked = true;
    this.lockedBodyScrollY = window.scrollY || window.pageYOffset || 0;
    document.body.style.top = `-${this.lockedBodyScrollY}px`;
    document.body.classList.add('keeparr-mobile-compose-open');
  }
  private unlockBodyScroll() {
    if (!this.bodyScrollLocked) return;
    const scrollY = this.lockedBodyScrollY;
    this.bodyScrollLocked = false;
    document.body.classList.remove('keeparr-mobile-compose-open');
    document.body.style.top = '';
    window.scrollTo(0, scrollY);
    this.lockedBodyScrollY = 0;
  }

  // Track the soft-keyboard height on mobile so the sticky bottom toolbar can
  // float above it instead of being hidden behind it.
  private viewportListener?: () => void;
  private bindKeyboardOffset() {
    const vv = (window as any).visualViewport as VisualViewport | undefined;
    if (!vv) return;
    const update = () => {
      const offset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty('--keyboard-offset', `${offset}px`);
    };
    this.viewportListener = update;
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    update();
  }

  private unbindKeyboardOffset() {
    const vv = (window as any).visualViewport as VisualViewport | undefined;
    if (!vv || !this.viewportListener) return;
    vv.removeEventListener('resize', this.viewportListener);
    vv.removeEventListener('scroll', this.viewportListener);
    document.documentElement.style.removeProperty('--keyboard-offset');
    this.viewportListener = undefined;
  }

  private updateLastEditedTime() {
    if (!this.noteToEdit.updatedAt) {
      this.lastEditedTime = 'just now';
      return;
    }
    const date = new Date(this.noteToEdit.updatedAt);
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();
    
    let timeStr = '';
    if (isToday) {
      timeStr = date.toLocaleTimeString([], {
        hour: this.preferences.value.useTwentyFourHourTime ? '2-digit' : 'numeric',
        minute: '2-digit',
        hour12: this.preferences.value.useTwentyFourHourTime ? false : undefined
      });
    } else {
      timeStr = date.toLocaleDateString([], { month: 'short', day: 'numeric' });
    }

    if (this.noteToEdit.lastEditorUserId && this.noteToEdit.lastEditorUserId !== this.auth.currentUser?.id) {
      this.lastEditedTime = `Edited ${timeStr}, by ${this.noteToEdit.lastEditorDisplayName}`;
    } else {
      this.lastEditedTime = `Edited ${timeStr}`;
    }
  }

  ngOnDestroy() {
    // Navigation or an unmount with unsaved edits: write the draft before teardown.
    void this.flushEditorSession();
    document.removeEventListener('visibilitychange', this.editorLifecycleFlush);
    window.removeEventListener('pagehide', this.editorPageHideFlush);
    window.removeEventListener('beforeunload', this.editorPageHideFlush);
    this.destroyed = true;
    this.editorPreviewGeneration++;
    if (this.editorLinkDecorationFrame) {
      cancelAnimationFrame(this.editorLinkDecorationFrame);
      this.editorLinkDecorationFrame = undefined;
    }
    this.saveNoteSubscription?.unsubscribe();
    if (this.isEditing && this.noteToEdit.id) {
      this.notesService.leaveNote(this.noteToEdit.id);
    }
    this.coEditSubscription?.unsubscribe();
    this.notesListSubscription?.unsubscribe();
    this.autoSaveSubscription?.unsubscribe();
    this.mobileComposerSubscription?.unsubscribe();
    this.widgetCreateSubscription?.unsubscribe();
    this.closeMobileComposerSubscription?.unsubscribe();
    this.preferencesSubscription?.unsubscribe();
    document.removeEventListener('selectionchange', this.textSelectionChangeHandler);
    window.removeEventListener('resize', this.textSelectionRepositionHandler);
    document.removeEventListener('scroll', this.textSelectionRepositionHandler, true);
    if (this.textSelectionFrame) cancelAnimationFrame(this.textSelectionFrame);
    this.unbindKeyboardOffset();
    this.unbindAndroidBackgroundLocationResume();
    this.unlockBodyScroll();
    // Everything below is owned by this editor instance and must not outlive it.
    this.lifecycle.dispose();
    document.removeEventListener('mousedown', this.mouseDownEvent);
    document.removeEventListener('mousedown', this.pickerOutsideHandler);
    this.teardownDrawingResize();
    this.destroyTimePicker();
    if (this.cboxSuggestionBlurTimer) clearTimeout(this.cboxSuggestionBlurTimer);
    this.clearCboxDragState();
    this.drawingHistory.reset();
  }

  /** A newer version arrived while the editor held unsaved edits, so it was not applied. */
  private externalUpdatePending = false;

  private hasUnsavedEdits() {
    if (this.coEditSaveInFlight) return true;
    try {
      return this.noteChangedForSave(this.liveEditorNote());
    } catch {
      return true;
    }
  }

  /**
   * The version the editor's content derives from, passed with a save made after a newer version was held back, so the
   * three-way merge uses the editor's real base instead of the (newer) cache.
   */
  private editBaseForSave() {
    if (!this.externalUpdatePending) return undefined;
    const snapshot = this.saveBaselineSnapshot ?? this.noteSaveSnapshot(this.noteToEdit);
    return { revision: this.noteToEdit.revision ?? 0, fields: JSON.parse(snapshot) };
  }

  /**
   * A new version of the open note reached the list. Whatever its author (another user, or this user on another device),
   * it is shown unless it is the editor's own content; a version held back while there were unsaved edits is shown once
   * the editor is clean again, which is when its merged result arrives.
   */
  private onNoteListChanged(note: NoteI) {
    // The list emits for every change anywhere; a note object already judged to be the editor's own is not compared again.
    if (note.isCardPreview || note === this.ownListNote) return;
    const snapshot = this.noteSaveSnapshot(note);
    if (snapshot === this.inFlightSaveSnapshot) {
      this.ownListNote = note;
      return;
    }
    if (snapshot === (this.saveBaselineSnapshot ?? this.noteSaveSnapshot(this.noteToEdit))) {
      // Nothing differs from what the editor derives from, so no newer version is being held back.
      this.externalUpdatePending = false;
      this.ownListNote = note;
      return;
    }
    this.applyExternalUpdate(note);
  }

  applyExternalUpdate(note: NoteI) {
    // A card preview is a truncated projection and must never replace the editor's full content.
    if (note.isCardPreview) return;
    // Remote content must not overwrite what the user has typed and not yet saved; the save is merged field by field.
    if (this.hasUnsavedEdits()) {
      this.externalUpdatePending = true;
      return;
    }
    this.externalUpdatePending = false;
    if (this.noteMain?.nativeElement) {
      this.noteColor = note.bgColor || '';
      this.noteBgImage = note.bgImage || '';
      this.applyNoteSurface();
    }
    // The saved baseline below covers these too, so the editor must show them as well: otherwise they would count as
    // unsaved edits forever, or be written back over the newer values when the note is closed.
    if (this.notePin?.nativeElement) this.notePin.nativeElement.dataset['pinned'] = String(!!note.pinned);
    this.isArchived = !!note.archived;
    this.isTrashed = !!note.trashed;
    this.binderName = note.binder || '';
    const labelStates = new Map((note.labels || []).map(label => [label.name, label.added] as const));
    this.labels.forEach(label => { label.added = !!labelStates.get(label.name); });
    if (!this.cboxDragImage) {
      this.checkBoxes = this.normalizeCheckBoxes(note.checkBoxes || []);
      this.resetCboxHistory();
    }
    const oldDrawing = this.images.find(i => i.id === 'drawing');
    this.images = (note.images || []).map(image => ({ ...image, dataUrl: this.auth.authenticatedImageUrl(image.dataUrl) }));
    this.attachments = note.attachments || [];
    const newDrawing = this.images.find(i => i.id === 'drawing');
    if (this.isDrawingNote && newDrawing && newDrawing.dataUrl !== oldDrawing?.dataUrl) {
      this.drawingHistory.reset(newDrawing.dataUrl);
      this.restoreDrawingHistory();
    }
    // Modes first, then the text (a remote 'show checkboxes' or hybrid change must not be written into elements that are
    // about to be replaced: the next close would save an empty body).
    this.applyNoteToEditor(note, { preserveCaret: true });
    // The editor now shows this version: it is the new base for the next save.
    this.noteToEdit = {
      ...this.noteToEdit, revision: note.revision ?? this.noteToEdit.revision, labels: note.labels || [],
      noteTitle: note.noteTitle ?? this.noteToEdit.noteTitle, noteBody: note.noteBody ?? this.noteToEdit.noteBody
    };
    this.saveBaselineSnapshot = this.noteSaveSnapshot(note);
    this.cd.detectChanges();
  }

  updateHtmlWithCursorPreservation(element: HTMLElement, newHtml: string) {
    const selection = window.getSelection();
    let savedOffset = 0;
    let hasFocus = document.activeElement === element;
    
    if (hasFocus && selection && selection.rangeCount > 0) {
      const range = selection.getRangeAt(0);
      const preSelectionRange = range.cloneRange();
      preSelectionRange.selectNodeContents(element);
      preSelectionRange.setEnd(range.startContainer, range.startOffset);
      savedOffset = preSelectionRange.toString().length;
    }
    
    element.innerHTML = newHtml;
    
    if (hasFocus && selection) {
      let charIndex = 0;
      const range = document.createRange();
      range.setStart(element, 0);
      range.collapse(true);
      
      const nodeStack: Node[] = [element];
      let node;
      let foundStart = false;
      
      while (!foundStart && (node = nodeStack.pop())) {
        if (node.nodeType === 3) {
          const nextCharIndex = charIndex + (node.textContent?.length || 0);
          if (!foundStart && savedOffset >= charIndex && savedOffset <= nextCharIndex) {
            range.setStart(node, savedOffset - charIndex);
            range.setEnd(node, savedOffset - charIndex);
            foundStart = true;
          }
          charIndex = nextCharIndex;
        } else {
          let i = node.childNodes.length;
          while (i--) {
            nodeStack.push(node.childNodes[i]);
          }
        }
      }
      if (!foundStart) {
        // Link previews replace a long URL text run with a short atomic card.
        // A saved offset can therefore be past the end of the rewritten text;
        // put the caret after the final slot instead of at the body's start.
        const lastSlot = element.querySelector<HTMLElement>('.editor-link-preview-slot:last-of-type')
        if (lastSlot && !lastSlot.nextSibling) range.setStartAfter(lastSlot)
        else { range.selectNodeContents(element); range.collapse(false) }
      }
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }

  deleteImage(image: any) {
    this.images = this.images.filter(img => img.id !== image.id)
    this.queueCoEditAutosave()
  }

  getActiveReminder() {
    if (this.pendingReminderDate) {
      return { dueAtUtc: this.pendingReminderDate.toISOString(), status: 'pending' as const }
    }
    if (this.pendingReminderLocation) {
      return { locationName: this.pendingReminderLocation.locationName, status: 'pending' as const }
    }
    if (!this.isEditing || !this.noteToEdit.id) return null
    return this.reminderService.reminders$.value.find(r => r.noteId === this.noteToEdit.id && r.status === 'pending')
  }

  getPastReminder() {
    if (!this.preferences.value.showPastReminders || !this.isEditing || !this.noteToEdit.id) return null
    return this.reminderService.getFiredForNote(this.noteToEdit.id) || null
  }

  getDisplayedReminder() {
    return this.getActiveReminder() || this.getPastReminder()
  }

  reminderChipTapped(event: Event, status?: string) {
    if (status !== 'fired') {
      this.alarmIconTapped(event)
      return
    }
    event.stopPropagation()
    this.showReminderPicker = !this.showReminderPicker
    document.removeEventListener('mousedown', this.pickerOutsideHandler)
    if (this.showReminderPicker) {
      this.lifecycle.timeout(() => document.addEventListener('mousedown', this.pickerOutsideHandler), 0)
    }
  }

  reschedulePastReminder(event: Event) {
    event.stopPropagation()
    this.closeReminderPicker()
    if (this.keeparrPlugins.supportsNativeLocationReminders) {
      this.openReminderTypeDialog()
      return
    }
    this.customDate = ''
    this.customTime = ''
    this.calendarMonth = this.startOfMonth(new Date())
    this.destroyTimePicker()
    this.showReminderDateDialog = true
  }

  @ViewChild('alarmDateInp') customDateInp?: ElementRef<HTMLInputElement>
  @ViewChild('customTimeInp') customTimeInp?: ElementRef<HTMLInputElement>

  alarmIconTapped(event: Event) {
    event.stopPropagation()

    // iOS Safari requires Notification.requestPermission() to be invoked
    // synchronously inside a user gesture. Fire it on this tap so the
    // gesture token is still alive when iOS asks.
    this.promptForNotificationPermission()

    // If a reminder already exists, toggle the inline "Remove reminder"
    // panel — there's no overlaid date input in that case.
    if (this.getActiveReminder()) {
      if (this.showReminderPicker) {
        this.closeReminderPicker()
      } else {
        this.showReminderPicker = true
        document.removeEventListener('mousedown', this.pickerOutsideHandler)
        this.lifecycle.timeout(() => document.addEventListener('mousedown', this.pickerOutsideHandler), 0)
      }
      return
    }

    if (this.keeparrPlugins.supportsNativeLocationReminders) {
      this.openReminderTypeDialog()
      return
    }

    this.customDate = ''
    this.customTime = ''
    this.calendarMonth = this.startOfMonth(new Date())
    this.destroyTimePicker()
    this.showReminderDateDialog = true
  }

  openReminderTypeDialog() {
    this.showReminderPicker = false
    this.showReminderTypeDialog = true
    this.showReminderDateDialog = false
    this.showReminderLocationDialog = false
    this.customDate = ''
    this.customTime = ''
    this.calendarMonth = this.startOfMonth(new Date())
    this.destroyTimePicker()
    this.resetLocationState()
    document.removeEventListener('mousedown', this.pickerOutsideHandler)
    this.lifecycle.timeout(() => document.addEventListener('mousedown', this.pickerOutsideHandler), 0)
  }

  chooseReminderDateTime() {
    this.showReminderTypeDialog = false
    this.showReminderDateDialog = true
  }

  chooseReminderPlace() {
    this.showReminderTypeDialog = false
    this.showReminderLocationDialog = true
    this.openPlaceChooser()
  }

  cancelReminderType() {
    this.closeReminderPicker()
  }

  private openDateThenTimeFlow(trigger?: HTMLElement | null) {
    this.customDate = ''
    this.customTime = ''
    this.destroyTimePicker()

    const dateInput = this.customDateInp?.nativeElement
    if (!dateInput) return

    dateInput.value = ''
    const minDate = new Date()
    minDate.setHours(0, 0, 0, 0)
    dateInput.min = this.formatLocalDateInput(minDate)

    // Anchor the system picker next to the alarm icon that triggered it,
    // not at the input's CSS position. Without this, Chrome/Firefox render
    // the calendar at the off-screen input location (top-left of the modal
    // in our case), and iOS sometimes refuses to open it at all.
    this.positionPickerInput(dateInput, trigger || null)

    try {
      if (typeof (dateInput as any).showPicker === 'function') {
        (dateInput as any).showPicker()
      } else {
        dateInput.focus()
        dateInput.click()
      }
    } catch {
      dateInput.focus()
    }
  }

  // Two-stage confirmation flow: tapping the alarm icon opens the system
  // date picker. When the user picks a date the input's `change` event
  // fires — but instead of auto-progressing to the time picker (which on
  // iOS happens too eagerly when the user just dismisses the wheel), we
  // surface a small "Pick time" button. The user explicitly confirms by
  // tapping it, which then opens the time picker. This avoids the iOS
  // Safari behaviour of committing the wheel's default value on dismiss.
  pendingDateConfirm: { dateInput: HTMLInputElement; timeInput: HTMLInputElement; date: string } | null = null

  onAlarmDateFocus(_input: HTMLInputElement) {}
  onAlarmDateBlur(_input: HTMLInputElement, _timeInput: HTMLInputElement) {}

  onAlarmDateInputChange(input: HTMLInputElement, timeInput: HTMLInputElement) {
    if (!input.value) {
      this.pendingDateConfirm = null
      return
    }
    this.customDate = input.value
    this.pendingDateConfirm = { dateInput: input, timeInput, date: input.value }
  }

  confirmPendingDate() {
    const p = this.pendingDateConfirm
    if (!p) return
    this.pendingDateConfirm = null
    this.createTimePicker(p.dateInput, p.timeInput)
    this.customTimePicker?.open()
  }

  cancelPendingDate() {
    if (this.pendingDateConfirm) {
      this.pendingDateConfirm.dateInput.value = ''
    }
    this.pendingDateConfirm = null
    this.customDate = ''
  }

  formatPendingDateLabel(iso: string): string {
    if (!iso) return ''
    const [y, m, d] = iso.split('-').map(Number)
    if (!y || !m || !d) return iso
    const date = new Date(y, m - 1, d)
    return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
  }

  // Legacy passthrough for any callers still wired to onGlobalDateChange.
  onGlobalDateChange(dateInput: HTMLInputElement, timeInput: HTMLInputElement) {
    this.onAlarmDateInputChange(dateInput, timeInput)
  }

  private formatLocalDateInput(date: Date) {
    const yyyy = date.getFullYear()
    const mm = String(date.getMonth() + 1).padStart(2, '0')
    const dd = String(date.getDate()).padStart(2, '0')
    return `${yyyy}-${mm}-${dd}`
  }

  todayDateInput() {
    const minDate = new Date()
    minDate.setHours(0, 0, 0, 0)
    return this.formatLocalDateInput(minDate)
  }

  calendarMonthLabel() {
    return this.calendarMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  }

  calendarDays() {
    const month = this.calendarMonth.getMonth()
    const year = this.calendarMonth.getFullYear()
    const first = new Date(year, month, 1)
    const start = new Date(first)
    start.setDate(1 - first.getDay())
    const today = this.todayDateInput()
    const selected = this.customDate

    return Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start)
      date.setDate(start.getDate() + index)
      const iso = this.formatLocalDateInput(date)
      return {
        date: iso,
        day: date.getDate(),
        currentMonth: date.getMonth() === month,
        disabled: iso < today,
        selected: iso === selected,
        today: iso === today
      }
    })
  }

  shiftCalendarMonth(delta: number) {
    const next = new Date(this.calendarMonth)
    next.setMonth(next.getMonth() + delta)
    this.calendarMonth = this.startOfMonth(next)
  }

  selectCalendarDate(date: string) {
    if (date < this.todayDateInput()) return
    this.customDate = date
  }

  private startOfMonth(date: Date) {
    return new Date(date.getFullYear(), date.getMonth(), 1)
  }

  confirmReminderDate(timeInput: HTMLInputElement) {
    if (!this.customDate) return
    this.showReminderDateDialog = false
    this.createTimePicker(null, timeInput)
    this.customTimePicker?.open()
  }

  cancelReminderDate() {
    this.customDate = ''
    this.showReminderDateDialog = false
  }

  private positionPickerInput(input: HTMLInputElement, trigger: HTMLElement | null) {
    if (!trigger) {
      input.style.left = '50%'
      input.style.top = '50%'
      return
    }
    const rect = trigger.getBoundingClientRect()
    input.style.left = `${Math.max(0, rect.left)}px`
    input.style.top = `${Math.max(0, rect.bottom)}px`
  }

  closeReminderPicker() {
    this.showReminderPicker = false
    this.showReminderTypeDialog = false
    this.showReminderDateDialog = false
    this.showReminderLocationDialog = false
    this.resetReminderRepeatState()
    this.resetLocationState()
    this.destroyTimePicker()
    document.removeEventListener('mousedown', this.pickerOutsideHandler)
  }

  setReminderRepeatType(type: ReminderRepeatType) {
    this.reminderRepeatType = type
    if (type !== 'custom_days') this.reminderRepeatCustomDays = 2
  }

  private selectedReminderRepeatRule(): ReminderRepeatRule | null {
    if (this.reminderRepeatType === 'none') {
      return this.reminderMoveToTopOnTrigger ? { type: 'none', moveToTopOnTrigger: true } : null
    }
    const intervalDays = Math.max(1, Math.floor(Number(this.reminderRepeatCustomDays) || 1))
    return {
      type: this.reminderRepeatType,
      ...(this.reminderRepeatType === 'custom_days' ? { intervalDays } : {}),
      moveToTopOnTrigger: this.reminderMoveToTopOnTrigger
    }
  }

  private resetReminderRepeatState() {
    this.reminderRepeatType = 'none'
    this.reminderRepeatCustomDays = 2
    this.reminderMoveToTopOnTrigger = false
  }

  // Synchronous-from-gesture permission request. iOS Safari refuses to show
  // the prompt unless Notification.requestPermission() is invoked directly
  // in a user gesture, so this MUST not await anything before the call.
  private promptForNotificationPermission() {
    if (typeof Notification === 'undefined') return
    if (Notification.permission === 'granted') {
      this.reminderService.requestBrowserNotifications()
      return
    }
    if (Notification.permission === 'denied') {
      try {
        (window as any).Snackbar?.show({
          pos: 'bottom-left',
          text: 'Notifications are blocked. Enable them in Settings → Notifications → Keeparr.',
          duration: 5000
        })
      } catch {}
      return
    }
    if (this.reminderService.isIos() && !this.reminderService.isStandalone()) {
      try {
        (window as any).Snackbar?.show({
          pos: 'bottom-left',
          text: 'On iOS, open Keeparr from the Home Screen icon to enable reminders. (Safari tabs cannot register notifications.)',
          duration: 6000
        })
      } catch {}
      return
    }
    const result = Notification.requestPermission()
    if (result && typeof result.then === 'function') {
      result.then(permission => {
        if (permission === 'granted') {
          this.reminderService.requestBrowserNotifications()
        }
      }).catch(() => {})
    }
  }

  private pickerOutsideHandler = (event: Event) => {
    const target = event.target as HTMLElement
    const picker = document.querySelector('.reminder-picker, .reminder-date-dialog')
    const isTimePickerClick = target.closest('.tp-ui-modal') || target.closest('.tp-ui-wrapper')
    if (picker && !picker.contains(target) && !isTimePickerClick) {
      this.closeReminderPicker()
    }
  }

  setReminder(date: Date) {
    // Backup prompt for users who skipped the picker open (e.g. via custom
    // date input). Permission was already requested when the picker opened.
    this.promptForNotificationPermission()
    const repeatRule = this.selectedReminderRepeatRule()
    if (this.isEditing && this.noteToEdit.id) {
      const existing = this.getDisplayedReminder()
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
      if (existing && (existing as any).id) {
        this.reminderService.update((existing as any).id, { dueAtUtc: date.toISOString(), status: 'pending', repeatRule })
          .then(result => { if (!result) this.showReminderSaveError() })
          .catch(() => this.showReminderSaveError())
      } else {
        this.reminderService.create({
          noteId: this.noteToEdit.id,
          dueAtUtc: date.toISOString(),
          timezone: tz,
          repeatRule,
          title: this.notePlainText(this.noteToEdit.noteTitle),
          body: this.notePlainText(this.noteToEdit.noteBody)
        }).then(result => { if (!result) this.showReminderSaveError() })
          .catch(() => this.showReminderSaveError())
      }
    } else {
      // For new notes, store locally until save
      this.pendingReminderDate = date
      this.pendingReminderRepeatRule = repeatRule
    }
    this.closeReminderPicker()
    this.resetReminderRepeatState()
    this.cd.detectChanges()
  }

  confirmCustom(dateInp: HTMLInputElement | null, timeInp: HTMLInputElement) {
    // Prefer our stored state over the raw input value to avoid race conditions
    const d = dateInp?.value || this.customDate
    const t = this.toTwentyFourHourTime(this.customTime || timeInp.value)
    
    if (!d || !t) return
    this.customPickerOpen = false
    this.setReminder(new Date(`${d}T${t}`))
  }

  async clearReminder(event: Event) {
    event.stopPropagation()
    if (this.pendingReminderDate || this.pendingReminderLocation) {
      this.pendingReminderDate = null
      this.pendingReminderRepeatRule = null
      this.pendingReminderLocation = null
      this.pendingAndroidLocationReminder = null
      this.showAndroidBackgroundLocationEducation = false
      this.androidBackgroundLocationMessage = ''
      this.unbindAndroidBackgroundLocationResume()
      this.closeReminderPicker()
      this.cd.detectChanges()
      return
    }
    if (this.isEditing && this.noteToEdit.id) {
      const existing = this.getDisplayedReminder()
      if (existing && (existing as any).id) await this.reminderService.delete((existing as any).id)
    } else {
      this.pendingReminderDate = null
      this.pendingReminderRepeatRule = null
      this.pendingReminderLocation = null
    }
    this.closeReminderPicker()
    this.cd.detectChanges()
  }

  private createTimePicker(dateInput: HTMLInputElement | null, timeInput: HTMLInputElement) {
    if (this.preferences.value.useTwentyFourHourTime) ensureTimepickerWheelPlugin()
    if (this.customTimePicker && this.customTimePickerInput === timeInput) {
      this.timePickerDateInput = dateInput || this.timePickerDateInput
      return
    }
    this.destroyTimePicker()
    this.timePickerDateInput = dateInput || undefined
    this.customTimePickerInput = timeInput
    timeInput.value = this.customTime || this.currentTimeValue()
    this.customTimePicker = new TimepickerUI(timeInput, {
      clock: {
        type: this.preferences.value.useTwentyFourHourTime ? '24h' : '12h',
        currentTime: { time: new Date(), updateInput: true }
      },
      ui: {
        mode: this.preferences.value.useTwentyFourHourTime ? 'compact-wheel' : 'clock',
        editable: false
      },
      callbacks: {
        onOpen: () => {
        },
        onConfirm: (data: ConfirmEventData) => {
          this.zone.run(() => {
            const hour = String(data.hour || '00').padStart(2, '0')
            const minutes = String(data.minutes || '00').padStart(2, '0')
            const period = data.type ? ` ${data.type}` : ''
            this.customTime = `${hour}:${minutes}${period}`
            const dInp = this.timePickerDateInput
            if (dInp?.value || this.customDate) {
              setTimeout(() => this.confirmCustom(dInp || null, timeInput), 0)
            }
          })
        }
      }
    })
    this.customTimePicker.create()
  }

  private timePickerDateInput?: HTMLInputElement

  private destroyTimePicker() {
    this.customTimePicker?.destroy({ keepInputValue: true })
    this.customTimePicker = undefined
    this.customTimePickerInput = undefined
  }

  private toTwentyFourHourTime(value: string) {
    if (!value) return ''
    const time = value.trim().toUpperCase().replace(/\./g, '') // handle p.m. -> PM
    const twelveHour = time.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/)
    if (twelveHour) {
      let hour = Number(twelveHour[1])
      if (twelveHour[3] === 'PM' && hour < 12) hour += 12
      if (twelveHour[3] === 'AM' && hour === 12) hour = 0
      return `${String(hour).padStart(2, '0')}:${twelveHour[2]}`
    }
    const twentyFourHour = time.match(/^(\d{1,2}):(\d{2})$/)
    if (!twentyFourHour) return ''
    const hour = Number(twentyFourHour[1])
    if (hour > 23 || Number(twentyFourHour[2]) > 59) return ''
    return `${String(hour).padStart(2, '0')}:${twentyFourHour[2]}`
  }

  private currentTimeValue() {
    return new Date().toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: this.preferences.value.useTwentyFourHourTime ? false : undefined
    })
  }

  inHours(n: number): Date { return new Date(Date.now() + n * 60 * 60 * 1000) }
  tomorrow(): Date { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d }
  nextWeek(): Date { const d = new Date(); const daysUntilMonday = ((8 - d.getDay()) % 7) || 7; d.setDate(d.getDate() + daysUntilMonday); d.setHours(9, 0, 0, 0); return d }
  formatReminderDate(isoString: string): string {
    return new Date(isoString).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: this.preferences.value.useTwentyFourHourTime ? '2-digit' : 'numeric',
      minute: '2-digit',
      hour12: this.preferences.value.useTwentyFourHourTime ? false : undefined
    })
  }

  // ─── Location reminders ───────────────────────────────────────────────

  async openPlaceChooser() {
    this.placeDialogView = 'choose'
    this.resetLocationState()
    this.savedPlacesSearch = ''
    this.locationTrigger = 'arrive'
    await Promise.all([this.loadSavedPlaces(), this.loadCurrentLocation()])
  }

  backFromPlaceDialog() {
    if (this.placeDialogView !== 'choose') {
      this.openPlaceChooser()
      return
    }
    this.showReminderLocationDialog = false
    this.showReminderTypeDialog = true
  }

  async loadSavedPlaces() {
    this.savedPlacesLoading = true
    this.savedPlacesError = ''
    try {
      this.savedPlaces = await this.savedPlacesService.list()
    } catch {
      this.savedPlacesError = 'Saved places could not load.'
    } finally {
      this.savedPlacesLoading = false
      this.cd.detectChanges()
    }
  }

  visiblePlaceItems(): PlaceListItem[] {
    const q = this.savedPlacesSearch.trim().toLowerCase()
    const items: PlaceListItem[] = [...this.savedPlaces]
    if (!this.savedPlaces.some(place => place.placeType === 'home')) {
      items.push({ id: 'home-prompt', name: 'Home', address: 'Add your home address', placeType: 'home', prompt: true })
    }
    if (!this.savedPlaces.some(place => place.placeType === 'work')) {
      items.push({ id: 'work-prompt', name: 'Work', address: 'Add your work address', placeType: 'work', prompt: true })
    }
    if (!q) return items
    return items.filter(place =>
      place.name.toLowerCase().includes(q) ||
      (place.address || '').toLowerCase().includes(q)
    )
  }

  visibleSavedPlaces() {
    const q = this.savedPlacesSearch.trim().toLowerCase()
    if (!q) return this.savedPlaces
    return this.savedPlaces.filter(place =>
      place.name.toLowerCase().includes(q) ||
      (place.address || '').toLowerCase().includes(q)
    )
  }

  placeIcon(placeType: SavedPlaceType) {
    switch (placeType) {
      case 'home': return 'home'
      case 'work': return 'business_center'
      case 'gym': return 'fitness_center'
      default: return 'location_on'
    }
  }

  placeDistanceLabel(place: PlaceListItem) {
    if ('prompt' in place) return ''
    if (this.currentLocationLoading && !this.currentLocation) return '...'
    if (!this.currentLocation) return ''
    const meters = this.distanceMeters(
      this.currentLocation.latitude,
      this.currentLocation.longitude,
      place.latitude,
      place.longitude
    )
    return this.formatDistance(meters)
  }

  openManagePlaces() {
    this.placeDialogView = 'manage'
    this.savedPlacesSearch = ''
  }

  openAddSavedPlace(seedType: SavedPlaceType = 'other') {
    this.placeDialogView = 'add'
    this.resetLocationState()
    this.locationTrigger = 'arrive'
    this.addPlaceType = seedType
    this.addPlaceName = seedType === 'other' ? '' : this.titleCase(seedType)
    this.addPlaceRadiusMeters = 100
  }

  openSearchPlace(keepPhrase = false) {
    const phrase = this.locationPhrase
    this.placeDialogView = 'search'
    this.resetLocationState()
    if (keepPhrase) this.locationPhrase = phrase
    this.locationTrigger = 'arrive'
  }

  async resolveLocation(view: PlaceDialogView = this.placeDialogView) {
    const phrase = this.locationPhrase.trim()
    if (!phrase) return
    this.resolving = true
    this.locationState = 'idle'
    try {
      if (!await this.ensureAndroidForegroundLocationDisclosureForSearch(view)) return
      await this.loadCurrentLocation()
      const result = await this.keeparrPlugins.resolveLocation(phrase, this.savedPlaces, this.currentLocation)
      if (!result) {
        this.permissionReason = 'Location search is not available in this version of the app.'
        this.locationState = 'permission'
        return
      }
      switch (result.status) {
        case 'resolved':
          this.resolvedLocation = result.location
          this.locationPhrase = result.location.displayName
          this.locationState = 'resolved'
          if (view === 'add' && !this.addPlaceName.trim()) {
            this.addPlaceName = this.suggestPlaceName(result.location.displayName)
          }
          this.hydrateLocationMapPreview(result.location)
          break
        case 'ambiguous':
          this.candidates = result.candidates
          this.locationState = 'ambiguous'
          break
        case 'notFound':
          this.locationState = 'notFound'
          break
        case 'needsLocationPermission':
          this.permissionReason = result.reason
          this.locationState = 'permission'
          break
      }
    } finally {
      this.resolving = false
    }
  }

  selectCandidate(candidate: ResolvedLocation) {
    this.resolvedLocation = candidate
    this.locationPhrase = candidate.displayName
    this.locationState = 'resolved'
    if (this.placeDialogView === 'add' && !this.addPlaceName.trim()) {
      this.addPlaceName = this.suggestPlaceName(candidate.displayName)
    }
    this.hydrateLocationMapPreview(candidate)
  }

  resetLocationState() {
    this.locationState = 'idle'
    this.locationPhrase = ''
    this.resolvedLocation = null
    this.locationMapPreview = ''
    this.candidates = []
    this.resolving = false
    this.permissionReason = ''
  }

  clearLocation() {
    this.resetLocationState()
    this.showReminderLocationDialog = false
  }

  async confirmSavedPlaceReminder(place: LocationSavedPlace) {
    await this.prepareLocationReminder({
      displayName: place.name || place.address || 'Saved place',
      latitude: place.latitude,
      longitude: place.longitude,
      radiusMeters: place.radiusMeters,
      confidence: 'high',
      source: 'savedLocation'
    }, place.locationTrigger)
  }

  choosePlaceItem(place: PlaceListItem) {
    if ('prompt' in place) {
      this.openAddSavedPlace(place.placeType)
      return
    }
    this.confirmSavedPlaceReminder(place)
  }

  async confirmLocationReminder(location = this.resolvedLocation, trigger = this.locationTrigger) {
    if (!location) return
    await this.prepareLocationReminder(location, trigger)
  }

  private async prepareLocationReminder(location: ResolvedLocation, trigger: LocationTrigger) {
    const permissionReady = await this.ensureLocationReminderPermissionsOrEducate(location, trigger)
    if (!permissionReady) return
    this.setPendingLocationReminder(location, trigger)
  }

  private async ensureLocationReminderPermissionsOrEducate(location: ResolvedLocation, trigger: LocationTrigger) {
    const status = await this.reminderService.getAndroidLocationPermissionStatus()
    if (!status) return true

    let locationStatus = status
    if (!locationStatus.foregroundGranted) {
      this.pendingAndroidLocationReminder = { location, trigger }
      this.androidLocationEducationMode = 'foreground'
      this.androidBackgroundLocationMessage = ''
      this.showAndroidBackgroundLocationEducation = true
      this.cd.detectChanges()
      return false
    }

    if (!locationStatus.backgroundGranted) {
      this.pendingAndroidLocationReminder = { location, trigger }
      this.androidLocationEducationMode = 'background'
      this.androidBackgroundLocationMessage = ''
      this.showAndroidBackgroundLocationEducation = true
      this.bindAndroidBackgroundLocationResume()
      this.cd.detectChanges()
      return false
    }

    const notificationsOk = await this.reminderService.ensureAndroidGeofenceNotificationPermission()
    if (!notificationsOk) {
      this.permissionReason = 'Notification permission is needed so Keeparr can show location reminder alerts.'
      this.locationState = 'permission'
      return false
    }
    return true
  }

  private async ensureAndroidForegroundLocationDisclosureForSearch(view: PlaceDialogView) {
    const status = await this.reminderService.getAndroidLocationPermissionStatus()
    if (!status || status.foregroundGranted) return true
    this.pendingAndroidLocationSearch = { view }
    this.pendingAndroidLocationReminder = null
    this.androidLocationEducationMode = 'foreground'
    this.androidBackgroundLocationMessage = ''
    this.showAndroidBackgroundLocationEducation = true
    this.cd.detectChanges()
    return false
  }

  async continueAndroidLocationDisclosure() {
    if (this.androidLocationEducationMode === 'background') {
      await this.openAndroidBackgroundLocationSettings()
      return
    }

    const pendingReminder = this.pendingAndroidLocationReminder
    const pendingSearch = this.pendingAndroidLocationSearch
    if (!pendingReminder && !pendingSearch) return
    this.androidBackgroundLocationMessage = ''

    const status = await this.reminderService.requestAndroidForegroundLocationPermission()
    if (!status?.foregroundGranted) {
      this.androidBackgroundLocationMessage = 'Location permission is needed to create location reminders.'
      this.cd.detectChanges()
      return
    }

    if (pendingSearch) {
      this.pendingAndroidLocationSearch = null
      this.showAndroidBackgroundLocationEducation = false
      this.androidBackgroundLocationMessage = ''
      this.resolveLocation(pendingSearch.view)
      return
    }

    const pending = pendingReminder!
    if (!status.backgroundGranted) {
      this.androidLocationEducationMode = 'background'
      this.androidBackgroundLocationMessage = ''
      this.bindAndroidBackgroundLocationResume()
      this.cd.detectChanges()
      return
    }

    const notificationsOk = await this.reminderService.ensureAndroidGeofenceNotificationPermission()
    if (!notificationsOk) {
      this.androidBackgroundLocationMessage = 'Notification permission is needed so Keeparr can show this reminder.'
      this.cd.detectChanges()
      return
    }

    this.pendingAndroidLocationReminder = null
    this.showAndroidBackgroundLocationEducation = false
    this.androidBackgroundLocationMessage = ''
    this.unbindAndroidBackgroundLocationResume()
    this.setPendingLocationReminder(pending.location, pending.trigger)
  }

  async openAndroidBackgroundLocationSettings() {
    this.androidBackgroundLocationMessage = ''
    await this.reminderService.openAndroidBackgroundLocationSettings()
  }

  cancelAndroidBackgroundLocationEducation() {
    this.showAndroidBackgroundLocationEducation = false
    this.androidLocationEducationMode = 'background'
    this.androidBackgroundLocationMessage = ''
    this.pendingAndroidLocationReminder = null
    this.pendingAndroidLocationSearch = null
    this.unbindAndroidBackgroundLocationResume()
  }

  private bindAndroidBackgroundLocationResume() {
    if (this.androidBackgroundLocationResumeHandler || typeof document === 'undefined') return
    this.androidBackgroundLocationResumeHandler = () => {
      if (document.visibilityState === 'visible') this.resumePendingAndroidLocationReminder()
    }
    this.androidBackgroundLocationFocusHandler = () => this.resumePendingAndroidLocationReminder()
    document.addEventListener('visibilitychange', this.androidBackgroundLocationResumeHandler)
    window.addEventListener('focus', this.androidBackgroundLocationFocusHandler)
  }

  private unbindAndroidBackgroundLocationResume() {
    if (this.androidBackgroundLocationResumeHandler) {
      document.removeEventListener('visibilitychange', this.androidBackgroundLocationResumeHandler)
      this.androidBackgroundLocationResumeHandler = undefined
    }
    if (this.androidBackgroundLocationFocusHandler) {
      window.removeEventListener('focus', this.androidBackgroundLocationFocusHandler)
      this.androidBackgroundLocationFocusHandler = undefined
    }
  }

  private async resumePendingAndroidLocationReminder() {
    const pending = this.pendingAndroidLocationReminder
    if (!pending || this.androidBackgroundLocationResumeRunning) return
    this.androidBackgroundLocationResumeRunning = true
    try {
      const status = await this.reminderService.getAndroidLocationPermissionStatus()
      if (!status?.backgroundGranted) {
        this.androidBackgroundLocationMessage = 'Permission still needed. Choose “Allow all the time” to enable this reminder.'
        this.showAndroidBackgroundLocationEducation = true
        this.cd.detectChanges()
        return
      }
      const notificationsOk = await this.reminderService.ensureAndroidGeofenceNotificationPermission()
      if (!notificationsOk) {
        this.androidBackgroundLocationMessage = 'Notification permission is needed so Keeparr can show this reminder.'
        this.showAndroidBackgroundLocationEducation = true
        this.cd.detectChanges()
        return
      }
      this.pendingAndroidLocationReminder = null
      this.showAndroidBackgroundLocationEducation = false
      this.androidBackgroundLocationMessage = ''
      this.unbindAndroidBackgroundLocationResume()
      this.setPendingLocationReminder(pending.location, pending.trigger)
    } finally {
      this.androidBackgroundLocationResumeRunning = false
    }
  }

  private setPendingLocationReminder(location: ResolvedLocation, trigger: LocationTrigger) {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    const pendingLocation = {
      locationName: location.displayName,
      latitude: location.latitude,
      longitude: location.longitude,
      radiusMeters: location.radiusMeters,
      locationTrigger: trigger,
      timezone: tz
    }

    this.pendingReminderDate = null
    this.pendingReminderLocation = pendingLocation
    this.clearLocation()
    this.showReminderLocationDialog = false
    this.cd.detectChanges()

    if (this.isEditing && this.noteToEdit.id) {
      const noteId = this.noteToEdit.id
      const title = this.notePlainText(this.noteTitle?.nativeElement?.innerHTML || this.noteToEdit.noteTitle || '')
      const body = this.notePlainText(this.noteBody?.nativeElement?.innerHTML || this.noteToEdit.noteBody || '')
      this.reminderService.create({
        noteId,
        locationName: pendingLocation.locationName,
        latitude: pendingLocation.latitude,
        longitude: pendingLocation.longitude,
        radiusMeters: pendingLocation.radiusMeters,
        locationTrigger: pendingLocation.locationTrigger,
        timezone: pendingLocation.timezone,
        title,
        body
      }).then(result => {
        if (result) {
          this.pendingReminderLocation = null
          this.cd.detectChanges()
        } else {
          this.showReminderSaveError()
        }
      }).catch(() => this.showReminderSaveError())
    }
  }

  async saveSavedPlace() {
    const location = this.resolvedLocation
    if (!location || !this.addPlaceName.trim() || this.addPlaceSaving) return
    this.addPlaceSaving = true
    try {
      await this.savedPlacesService.create({
        name: this.addPlaceName.trim(),
        address: location.displayName,
        placeType: this.addPlaceType,
        latitude: location.latitude,
        longitude: location.longitude,
        radiusMeters: this.addPlaceRadiusMeters,
        locationTrigger: this.locationTrigger,
        mapPreviewUrl: this.locationMapPreview || null
      })
      await this.loadSavedPlaces()
      this.placeDialogView = 'choose'
      this.resetLocationState()
    } catch {
      this.savedPlacesError = 'Saved place could not be saved.'
    } finally {
      this.addPlaceSaving = false
      this.cd.detectChanges()
    }
  }

  placeSwipeStart(event: PointerEvent, place: LocationSavedPlace) {
    this.placeSwipeStartPoint = { id: place.id, x: event.clientX, y: event.clientY }
  }

  placeSwipeMove(event: PointerEvent, place: LocationSavedPlace) {
    if (!this.placeSwipeStartPoint || this.placeSwipeStartPoint.id !== place.id) return
    const dx = event.clientX - this.placeSwipeStartPoint.x
    const dy = event.clientY - this.placeSwipeStartPoint.y
    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      this.swipingPlaceId = place.id
    }
  }

  async placeSwipeEnd(place: LocationSavedPlace) {
    if (!this.placeSwipeStartPoint || this.placeSwipeStartPoint.id !== place.id) return
    this.placeSwipeStartPoint = undefined
    if (this.swipingPlaceId !== place.id) this.swipingPlaceId = null
  }

  async deleteSavedPlace(place: LocationSavedPlace) {
    this.swipingPlaceId = null
    this.savedPlaces = this.savedPlaces.filter(item => item.id !== place.id)
    this.cd.detectChanges()
    try {
      await this.savedPlacesService.delete(place.id)
    } catch {
      this.savedPlacesError = 'Saved place could not be deleted.'
      await this.loadSavedPlaces()
    }
  }

  toggleLocationTrigger() {
    this.locationTrigger = this.locationTrigger === 'arrive' ? 'leave' : 'arrive'
  }

  setAddPlaceType(type: SavedPlaceType) {
    this.addPlaceType = type
    if (!this.addPlaceName.trim() && type !== 'other') {
      this.addPlaceName = this.titleCase(type)
    }
  }

  private suggestPlaceName(displayName: string) {
    return displayName.split(/[,\u2022]/)[0]?.trim().slice(0, 80) || ''
  }

  private titleCase(value: string) {
    return value.charAt(0).toUpperCase() + value.slice(1)
  }

  private loadCurrentLocation() {
    if (this.keeparrPlugins.isIos || this.currentLocation || typeof navigator === 'undefined' || !navigator.geolocation) {
      return Promise.resolve()
    }
    if (this.keeparrPlugins.isAndroid) {
      return this.reminderService.getAndroidLocationPermissionStatus().then(status => {
        if (!status?.foregroundGranted) return
        return this.readCurrentLocation()
      })
    }
    return this.readCurrentLocation()
  }

  private readCurrentLocation() {
    this.currentLocationLoading = true
    return new Promise<void>(resolve => {
      navigator.geolocation.getCurrentPosition(
        position => {
          this.currentLocation = {
            latitude: position.coords.latitude,
            longitude: position.coords.longitude
          }
          this.currentLocationLoading = false
          this.cd.detectChanges()
          resolve()
        },
        () => {
          this.currentLocationLoading = false
          this.cd.detectChanges()
          resolve()
        },
        { enableHighAccuracy: false, maximumAge: 5 * 60 * 1000, timeout: 4000 }
      )
    })
  }

  private distanceMeters(fromLat: number, fromLng: number, toLat: number, toLng: number) {
    const toRad = (value: number) => value * Math.PI / 180
    const earthRadiusMeters = 6371000
    const dLat = toRad(toLat - fromLat)
    const dLng = toRad(toLng - fromLng)
    const lat1 = toRad(fromLat)
    const lat2 = toRad(toLat)
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2
    return earthRadiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  }

  private formatDistance(meters: number) {
    if (meters < 1000) return `${Math.max(1, Math.round(meters))} m`
    const km = meters / 1000
    return `${km < 10 ? Number(km.toFixed(1)) : Math.round(km)} km`
  }

  private async hydrateLocationMapPreview(location: ResolvedLocation) {
    try {
      this.locationMapPreview = await this.keeparrPlugins.locationMapPreview(location) || ''
    } catch {
      this.locationMapPreview = ''
    } finally {
      this.cd.detectChanges()
    }
  }

  private showReminderSaveError() {
    try {
      Snackbar.show({ pos: 'bottom-left', text: "Reminder couldn't be saved", duration: 3500 })
    } catch {}
  }

  private showNoteSaveError(localPersistenceFailure = false) {
    try {
      Snackbar.show({
        pos: 'bottom-left',
        text: localPersistenceFailure
          ? "Note couldn't be saved on this device. It's still open; try again."
          : "Note couldn't be saved",
        duration: 3500
      })
    } catch {}
  }
}
