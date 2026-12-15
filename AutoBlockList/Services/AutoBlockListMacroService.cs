using System.Text;
using System.Globalization;
using Umbraco.Cms.Core.Models.Entities;
using Newtonsoft.Json;
using Umbraco.Cms.Core;
using AutoBlockList.Dtos;
using Umbraco.Extensions;
using Umbraco.Cms.Core.IO;
using Newtonsoft.Json.Linq;
using AutoBlockList.Constants;
using Umbraco.Cms.Core.Models;
using Umbraco.Cms.Core.Strings;
using Umbraco.Cms.Core.Services;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using System.Text.RegularExpressions;
using Umbraco.Cms.Core.Models.Blocks;
using Umbraco.Cms.Core.Serialization;
using Umbraco.Cms.Core.PropertyEditors;
using AutoBlockList.Services.interfaces;
using static Umbraco.Cms.Core.Constants;
using static Umbraco.Cms.Core.PropertyEditors.RichTextConfiguration;

namespace AutoBlockList.Services
{
	public class AutoBlockListMacroService : IAutoBlockListMacroService
	{
		private readonly ILogger<AutoBlockListMacroService> _logger;
		private readonly FileSystems _fileSystem;
		private readonly IFileService _fileService;
		private readonly IMacroService _macroService;
		private readonly IJsonSerializer _jsonSerializer;
		private readonly IAutoBlockListContext _hubContext;
		private readonly IDataTypeService _dataTypeService;
		private readonly IEntityService _entityService;
		private readonly IShortStringHelper _shortStringHelper;
		private readonly IContentTypeService _contentTypeService;
		private readonly IOptions<AutoBlockListSettings> _autoBlockListSettings;

		private static readonly string _partialViewDirectory = "/Views/Partials/richtext/Components/";

		private static readonly Regex MacroRegex = new Regex(
			@"(?is)(<\?UMBRACO_MACRO\b[^>]*?/>)|(<!--\?umb_macro\b.*?-->)|(\bumb-macro-holder\b)|(\bdata-macro-alias\b)",
			RegexOptions.Compiled);

		private static readonly Regex MacroParametersRegex = new Regex(
			@"(?is)\b(?<param>\w+)\s*=\s*(?:\\)?(?<q>['""])(?<value>.*?)\k<q>",
			RegexOptions.Compiled | RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);


		public AutoBlockListMacroService(ILogger<AutoBlockListMacroService> logger,
			FileSystems fileSystem,
			IFileService fileService,
			IMacroService macroService,
			IJsonSerializer jsonSerializer,
			IAutoBlockListContext hubContext,
			IDataTypeService dataTypeService,
			IEntityService entityService,
			IShortStringHelper shortStringHelper,
			IContentTypeService contentTypeService,
			IOptions<AutoBlockListSettings> autoBlockListSettings)
		{
			_logger = logger;
			_fileSystem = fileSystem;
			_fileService = fileService;
			_jsonSerializer = jsonSerializer;
			_macroService = macroService;
			_hubContext = hubContext;
			_dataTypeService = dataTypeService;
			_entityService = entityService;
			_shortStringHelper = shortStringHelper;
			_contentTypeService = contentTypeService;
			_autoBlockListSettings = autoBlockListSettings;
		}

		public string GetFolderNameForContentTypes() => _autoBlockListSettings.Value.FolderNameForContentTypes;

		public bool HasMacro(string content) => !string.IsNullOrEmpty(content) && MacroRegex.IsMatch(content);



		public string[] GetMacroStrings(string content)
		{
			return MacroRegex
					.Matches(content)
					.Cast<Match>()
					.Select(x => x.Value)
					.Where(a => !string.IsNullOrWhiteSpace(a))
					.ToArray();
		}

		public Dictionary<string, object> GetParametersFromMacro(string macroString)
		{
			var parameters = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);

			if (string.IsNullOrEmpty(macroString))
				return parameters;

			var matches = MacroParametersRegex.Matches(macroString);

			foreach (Match match in matches)
			{
				if (match.Success && match.Groups["param"].Success && match.Groups["value"].Success)
				{
					string paramName = match.Groups["param"].Value;
					string paramValue = match.Groups["value"].Value;

					parameters[paramName] = paramValue;
				}
			}

			// Umbraco also reads the legacy "alias" attribute.
			if (!parameters.ContainsKey("macroAlias") && parameters.Remove("alias", out var legacyAlias))
				parameters["macroAlias"] = legacyAlias;

			return parameters;
		}

		public string ProcessTinyMceContentForMacroConversion(string tinyMceContent, IPropertyType tinyMceDataType, string? culture = null)
			=> ProcessTinyMceContentForMacroConversion(tinyMceContent, tinyMceDataType, culture, out _);

		public string ProcessTinyMceContentForMacroConversion(string tinyMceContent, IPropertyType tinyMceDataType, string? culture, out bool failed)
		{
			failed = false;
			var macroStringReport = new ConvertReport
			{
				Status = AutoBlockListConstants.Status.Success
			};

			if (string.IsNullOrEmpty(tinyMceContent) || !HasMacro(tinyMceContent))
				return string.Empty;

			try
			{
				if (!RichTextPropertyEditorHelper.TryParseRichTextEditorValue(tinyMceContent, _jsonSerializer, _logger, out var richTextEditorValue))
				{
					macroStringReport.Status = AutoBlockListConstants.Status.Failed;
					macroStringReport.ErrorMessage = "Failed to parse rich text editor value.";
					_hubContext.Client?.AddReport(macroStringReport);
					failed = true;
					return string.Empty;
				}
				
				var macros = GetMacroStrings(richTextEditorValue.Markup);
				var converted = false;

				foreach (var macroString in macros)
				{
					macroStringReport = new ConvertReport
					{
						Task = $"Converting macro: '{macroString}' to document type {(!string.IsNullOrEmpty(culture) ? $"with culture:{culture}" : "")}",
						Status = AutoBlockListConstants.Status.Success
					};

					_hubContext.Client?.CurrentTask(macroStringReport.Task);

					var parameters = GetParametersFromMacro(macroString);
					if (!parameters.TryGetValue("macroAlias", out var macroAlias) || string.IsNullOrEmpty(macroAlias?.ToString()))
					{
						macroStringReport.Status = AutoBlockListConstants.Status.Failed;
						macroStringReport.ErrorMessage = "Macro alias parameter is missing.";
						_hubContext.Client?.AddReport(macroStringReport);
						failed = true;
						continue;
					}

					var macro = _macroService.GetByAlias(macroAlias.ToString()!);
					if (macro == null)
					{
						macroStringReport.Status = AutoBlockListConstants.Status.Failed;
						macroStringReport.ErrorMessage = $"Macro with alias '{macroAlias}' not found.";
						_hubContext.Client?.AddReport(macroStringReport);
						failed = true;
						continue;
					}

					var contentType = ConvertMacroToContentType(macro);
					if (contentType == null)
					{
						macroStringReport.Status = AutoBlockListConstants.Status.Failed;
						macroStringReport.ErrorMessage = $"Failed to convert macro '{macro.Name}' to content type.";
						_hubContext.Client?.AddReport(macroStringReport);
						failed = true;
						continue;
					}

					_hubContext.Client?.AddReport(macroStringReport);

					var dataConvertReport = new ConvertReport
					{
						Task = $"Converting macro to block list: '{contentType.Name}' {(!string.IsNullOrEmpty(culture) ? $"for culture: '{culture}'" : "")}",
						Status = AutoBlockListConstants.Status.Success
					};

					_hubContext.Client?.CurrentTask(dataConvertReport.Task);

					var dataType = _dataTypeService.GetDataType(tinyMceDataType.DataTypeId);
					if (dataType?.Editor?.GetConfigurationEditor() is not RichTextConfigurationEditor configEditor)
					{
						dataConvertReport.Status = AutoBlockListConstants.Status.Failed;
						_hubContext.Client?.AddReport(dataConvertReport);
						failed = true;
						continue;
					}

					_hubContext.Client?.AddReport(dataConvertReport);

					richTextEditorValue = ReplaceMacroWithBlockList(macroString, parameters, configEditor, dataType, contentType, richTextEditorValue);
					converted = true;

					var createPartialViewReport = CreatePartialView(macro, contentType.Alias);
					_hubContext.Client?.AddReport(createPartialViewReport);
				}

				return converted ? RichTextPropertyEditorHelper.SerializeRichTextEditorValue(richTextEditorValue, _jsonSerializer) : string.Empty;
			}
			catch (Exception ex)
			{
				macroStringReport.Status = AutoBlockListConstants.Status.Failed;
				macroStringReport.ErrorMessage = ex.Message;
				_hubContext.Client?.AddReport(macroStringReport);
				_logger.LogError(ex, "Error processing content for macro conversion: {Message}", ex.Message);
				failed = true;
				return string.Empty;
			}
		}

		public string ProcessBlockValues(string stringValue, IEnumerable<Guid> contentTypeKeys, string? culture = null)
			=> ProcessBlockValues(stringValue, contentTypeKeys, culture, out _);

		public string ProcessBlockValues(string stringValue, IEnumerable<Guid> contentTypeKeys, string? culture, out bool failed)
		{
			failed = false;
			if (string.IsNullOrEmpty(stringValue))
				return string.Empty;

			var root = JObject.Parse(stringValue);
			if (root["contentData"] is not JArray contentDataArray)
				return string.Empty;

			var contentBlocksWithRte = contentDataArray
				.OfType<JObject>()
				.Where(x => Guid.TryParse(x["contentTypeKey"]?.Value<string>(), out var key) && contentTypeKeys.Contains(key));

			// Only a converted macro counts as a change; re-serialising alone would change the formatting of an untouched value.
			var changed = false;

			foreach (var contentBlock in contentBlocksWithRte)
			{
				var contentTypeKey = Guid.Parse(contentBlock["contentTypeKey"].Value<string>());
				var contentTypeWithRichTextEditor = _contentTypeService.Get(contentTypeKey);

				if (contentTypeWithRichTextEditor == null)
					continue;

				var tinyMceProperies = contentTypeWithRichTextEditor.PropertyTypes.ToList();
				tinyMceProperies.AddRange(contentTypeWithRichTextEditor.CompositionPropertyTypes);

				foreach (var property in contentBlock.Properties().ToList())
				{
					var tinyMceProperty = tinyMceProperies.FirstOrDefault(x => x.Alias == property.Name);

					if (tinyMceProperty == null)
						continue;

					if (property.Value == null || property.Value.Type != JTokenType.String)
						continue;

					var rawValue = property.Value.Value<string>();

					if (tinyMceProperty.PropertyEditorAlias == PropertyEditors.Aliases.BlockList ||
						tinyMceProperty.PropertyEditorAlias == PropertyEditors.Aliases.BlockGrid)
					{
						var nestedValue = ProcessBlockValues(rawValue, contentTypeKeys, culture, out var nestedFailed);
						failed |= nestedFailed;
						if (!string.IsNullOrEmpty(nestedValue) && nestedValue != rawValue)
						{
							contentBlock[property.Name] = nestedValue;
							changed = true;
						}
					}
					else if (tinyMceProperty.PropertyEditorAlias == PropertyEditors.Aliases.TinyMce)
					{
						var updatedValue = ProcessTinyMceContentForMacroConversion(rawValue, tinyMceProperty, culture, out var macroFailed);
						failed |= macroFailed;

						if (string.IsNullOrEmpty(updatedValue))
							continue;

						contentBlock[property.Name] = updatedValue;
						changed = true;
					}
				}
			}

			return changed ? root.ToString(Formatting.None) : stringValue;
		}

		public bool ProcessContentForMacroConversion(IContent content, IPropertyType tinyMceDataType, string? culture = null)
			=> ProcessContentForMacroConversion(content, tinyMceDataType, culture, out _);

		public bool ProcessContentForMacroConversion(IContent content, IPropertyType tinyMceDataType, string? culture, out bool failed)
		{
			failed = false;
			var tinyMceContent = content.GetValue<string>(tinyMceDataType.Alias, culture);

			var macroStringReport = new ConvertReport
			{
				Status = AutoBlockListConstants.Status.Success
			};

			bool hasChanges = false;

			if (string.IsNullOrEmpty(tinyMceContent) || !HasMacro(tinyMceContent))
				return hasChanges;

			try
			{
				var newRichTextEditorValue = ProcessTinyMceContentForMacroConversion(tinyMceContent, tinyMceDataType, culture, out failed);

				if (!string.IsNullOrEmpty(newRichTextEditorValue)) 
				{
					hasChanges = true;
					content.SetValue(tinyMceDataType.Alias, newRichTextEditorValue, culture);
				}
					
				return hasChanges;
			}
			catch (Exception ex)
			{
				macroStringReport.Status = AutoBlockListConstants.Status.Failed;
				macroStringReport.ErrorMessage = ex.Message;
				_hubContext.Client?.AddReport(macroStringReport);
				_logger.LogError(ex, "Error processing content for macro conversion: {Message}", ex.Message);
				failed = true;
				return false;
			}
		}

		public ContentType ConvertMacroToContentType(IMacro macro)
		{
			string folderName = GetFolderNameForContentTypes();
			_contentTypeService.GetContainer(-1);
			var existingContainer = _contentTypeService.GetContainer(AutoBlockListConstants.ContentTypeFolderGuid);
			int existingId = existingContainer?.Id ?? -1;

			if (existingContainer == null)
			{
				var attempt = _contentTypeService.CreateContainer(-1, AutoBlockListConstants.ContentTypeFolderGuid, folderName);
				if (attempt.Success)
					existingId = attempt.Result.Entity.Id;
			}

			var contentTypeReport = new ConvertReport
			{
				Task = $"Creating document type for macro '{macro.Name}'",
				Status = AutoBlockListConstants.Status.Failed
			};

			try
			{
				var alreadyExists = TryGetContentTypeByAlias(macro.Alias, out string newAlias);
				if (alreadyExists != null)
				{
					contentTypeReport.Status = AutoBlockListConstants.Status.Skipped;
					_hubContext.Client?.AddReport(contentTypeReport);

					return alreadyExists;
				}

				ContentType contentType = new ContentType(_shortStringHelper, existingId)
				{
					Alias = !string.IsNullOrEmpty(newAlias) ? newAlias : macro.Alias,
					Name = macro.Name,
					Icon = "icon-settings-alt",
					IsElement = true,

				};

				var parametersGroup = new PropertyGroup(new PropertyTypeCollection(contentType.SupportsPublishing))
				{
					Alias = "parameters",
					Name = "Parameters",
					Type = PropertyGroupType.Tab,
					SortOrder = 0,
				};

				contentType.PropertyGroups.Add(parametersGroup);


				foreach (var property in macro.Properties)
				{
					var dataTypes = _dataTypeService.GetByEditorAlias(property.EditorAlias);

					if (dataTypes == null || !dataTypes.Any())
					{
						_hubContext.Client?.AddReport(new ConvertReport()
						{
							Task = $"Skipping property '{property.Name}' for macro '{macro.Name}' - No matching data type found for editor alias '{property.EditorAlias}'",
							Status = AutoBlockListConstants.Status.Skipped
						});

						continue;
					}

					parametersGroup.PropertyTypes.Add(new PropertyType(_shortStringHelper, dataTypes.FirstOrDefault())
					{
						Alias = property.Alias,
						Name = property.Name,

					});
				}

				_contentTypeService.Save(contentType);

				contentTypeReport.Status = AutoBlockListConstants.Status.Success;
				_hubContext.Client?.AddReport(contentTypeReport);

				return contentType;
			}
			catch (Exception ex)
			{
				_hubContext.Client?.AddReport(contentTypeReport);
				_logger.LogError(ex, "Error converting macro to content type: {Message}", ex.Message);
				return null;
			}
		}

		private ContentType TryGetContentTypeByAlias(string alias, out string newAlias)
		{
			var firstAttempt = _contentTypeService.Get(alias);
			if (firstAttempt != null)
			{
				var hasParametersGroup = firstAttempt.PropertyGroups.Any(x => x.Alias == "parameters");
				if (hasParametersGroup)
				{
					newAlias = firstAttempt.Alias;
					return firstAttempt as ContentType;
				}
				else
				{
					newAlias = "macro" + alias;
					return TryGetContentTypeByAlias(newAlias, out string temp);
				}
			}
			else
			{
				newAlias = alias;
				return null;
			}
		}

		// Macro picker parameters store int IDs, but these editors expect UDIs.
		private static readonly HashSet<string> PickerEditorAliases = new(StringComparer.OrdinalIgnoreCase)
		{
			PropertyEditors.Aliases.ContentPicker,
			PropertyEditors.Aliases.MultiNodeTreePicker,
		};

		public Dictionary<string, object> ConvertMacroParameterValues(Dictionary<string, object> parameters, IContentTypeComposition contentType)
		{
			var propertyTypes = contentType.CompositionPropertyTypes
				.GroupBy(x => x.Alias, StringComparer.OrdinalIgnoreCase)
				.ToDictionary(x => x.Key, x => x.First(), StringComparer.OrdinalIgnoreCase);

			var result = new Dictionary<string, object>(parameters);

			foreach (var (alias, rawValue) in parameters)
			{
				if (!propertyTypes.TryGetValue(alias, out var propertyType))
				{
					ReportWarning($"Parameter '{alias}' of macro '{contentType.Alias}' is not a parameter of the macro (renamed or removed?) - its value '{rawValue}' was not converted");
					continue;
				}

				if (!PickerEditorAliases.Contains(propertyType.PropertyEditorAlias)
					|| rawValue is not string value
					|| string.IsNullOrWhiteSpace(value))
				{
					continue;
				}

				result[alias] = ConvertIdsToUdis(value, alias, contentType.Alias);
			}

			return result;
		}

		public string ConvertIdsToUdis(string value, string parameterAlias, string macroAlias)
		{
			var udis = new List<string>();

			foreach (var item in value.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
			{
				if (UdiParser.TryParse(item, out Udi? existingUdi) && existingUdi != null)
				{
					udis.Add(item);
					continue;
				}

				IEntitySlim? entity = null;
				if (int.TryParse(item, NumberStyles.Integer, CultureInfo.InvariantCulture, out var id))
					entity = _entityService.Get(id);
				else if (Guid.TryParse(item, out var key))
					entity = _entityService.Get(key);

				if (entity == null)
				{
					ReportWarning($"Parameter '{parameterAlias}' of macro '{macroAlias}': '{item}' could not be resolved to a node (deleted?) - item removed");
					continue;
				}

				var objectType = Umbraco.Cms.Core.Models.ObjectTypes.GetUmbracoObjectType(entity.NodeObjectType);
				if (objectType is not (UmbracoObjectTypes.Document or UmbracoObjectTypes.Media or UmbracoObjectTypes.Member))
				{
					ReportWarning($"Parameter '{parameterAlias}' of macro '{macroAlias}': '{item}' is a {objectType}, not a document, media item or member - item removed");
					continue;
				}

				udis.Add(Udi.Create(objectType.GetUdiType(), entity.Key).ToString());
			}

			return string.Join(",", udis);
		}

		private void ReportWarning(string message)
		{
			_logger.LogWarning("{Message}", message);
			_hubContext.Client?.AddReport(new ConvertReport
			{
				Task = message,
				Status = AutoBlockListConstants.Status.Skipped
			});
		}

		public RichTextEditorValue ReplaceMacroWithBlockList(string macroString, Dictionary<string, object> parameters, RichTextConfigurationEditor configEditor, IDataType dataType, ContentType contentType, RichTextEditorValue richTextEditorValue)
		{
			var currentConfig = dataType.Configuration as RichTextConfiguration;
			var blocks = currentConfig?.Blocks?.ToList() ?? new List<RichTextBlockConfiguration>();

			if (!blocks.Any(b => b.ContentElementTypeKey == contentType.Key))
			{
				blocks.Add(new RichTextBlockConfiguration
				{
					ContentElementTypeKey = contentType.Key,
					Label = contentType.Name,
					EditorSize = "small"
				});


				var configValues = configEditor.ToConfigurationEditor(currentConfig);
				configValues["blocks"] = blocks;
				dataType.Configuration = configEditor.FromConfigurationEditor(configValues, currentConfig);
				_dataTypeService.Save(dataType);

				// Save returns nothing and a notification handler can cancel it, so check the block is on the data type.
				var saved = _dataTypeService.GetDataType(dataType.Key)?.Configuration as RichTextConfiguration;
				if (saved?.Blocks?.Any(b => b.ContentElementTypeKey == contentType.Key) != true)
				{
					_logger.LogWarning("Saving the rich text data type '{Name}' did nothing, a DataTypeSavingNotification handler probably cancelled it.", dataType.Name);
					throw new InvalidOperationException(AutoBlockListConstants.CheckLogs);
				}
			}

			var contentUdi = new GuidUdi("element", Guid.NewGuid());

			richTextEditorValue.Blocks ??= new BlockValue();
			richTextEditorValue.Blocks.ContentData.Add(new BlockItemData()
			{
				Udi = contentUdi,
				ContentTypeKey = contentType.Key,
				RawPropertyValues = ConvertMacroParameterValues(parameters.Where(x => !x.Key.Equals("macroAlias", StringComparison.OrdinalIgnoreCase)).ToDictionary(), contentType)
			});

			var layoutItem = new RichTextBlockLayoutItem()
			{
				ContentUdi = contentUdi,
			};


			richTextEditorValue.Blocks.Layout ??= new Dictionary<string, JToken>();

			var currentLayout = new List<RichTextBlockLayoutItem>();
			if (richTextEditorValue.Blocks.Layout.ContainsKey(PropertyEditors.Aliases.TinyMce))
			{
				var existingLayoutToken = richTextEditorValue.Blocks.Layout[PropertyEditors.Aliases.TinyMce];
				if (existingLayoutToken != null)
				{
					currentLayout = existingLayoutToken.ToObject<List<RichTextBlockLayoutItem>>() ?? new List<RichTextBlockLayoutItem>();
				}
			}

			currentLayout.Add(layoutItem);

			richTextEditorValue.Blocks.Layout[PropertyEditors.Aliases.TinyMce] = JToken.FromObject(currentLayout);
			richTextEditorValue.Markup = richTextEditorValue.Markup.ReplaceFirst(macroString, $"<umb-rte-block data-content-udi=\"{contentUdi}\"><!--Umbraco-Block--></umb-rte-block>");
			return richTextEditorValue;
		}

		public ConvertReport CreatePartialView(IMacro macro, string contentTypeAlias)
		{
			ConvertReport report = new ConvertReport
			{
				Task = $"Creating partial view for macro '{macro.Name}'",
				Status = AutoBlockListConstants.Status.Skipped
			};

			// Umbraco renders RTE blocks from richtext/Components/{element type alias}.cshtml
			string blockPartialView = _partialViewDirectory + contentTypeAlias + ".cshtml";

			if (macro.MacroSource != null && !_fileSystem.PartialViewsFileSystem.FileExists(blockPartialView))
			{
				var partialviewMacro = _fileService.GetPartialViewMacro(macro.MacroSource.Replace(SystemDirectories.MacroPartials, ""));

				if (partialviewMacro != null)
				{
					string content = partialviewMacro.Content?.Replace("@inherits Umbraco.Cms.Web.Common.Macros.PartialViewMacroPage", "@inherits Umbraco.Cms.Web.Common.Views.UmbracoViewPage<Umbraco.Cms.Core.Models.Blocks.RichTextBlockItem>") ?? "";

					using var stream = new MemoryStream(Encoding.UTF8.GetBytes(content));
					_fileSystem.PartialViewsFileSystem.AddFile(blockPartialView, stream);

					report.Status = AutoBlockListConstants.Status.Success;
				}
			}

			return report;
		}
	}
}
