/**
 * What five tables accepted in the version this release replaces (commit c7303c13d), as Convex exports a schema.
 * Four of them are the only old tables whose shape differs, so the only ones an older deploy could refuse rows of;
 * `bookingPayments` stays to show that a Stripe refund writes nothing new into it.
 */
export const PREVIOUS_SCHEMA: Record<'appointmentIntakeAnswers' | 'staffGrants' | 'bookingPayments' | 'customers' | 'receiptLinks', unknown> =
{
 "appointmentIntakeAnswers": {
  "type": "object",
  "value": {
   "appointmentId": {
    "fieldType": {
     "type": "id",
     "tableName": "appointments"
    },
    "optional": false
   },
   "subject": {
    "fieldType": {
     "type": "literal",
     "value": "activity"
    },
    "optional": false
   },
   "snapshot": {
    "fieldType": {
     "type": "object",
     "value": {
      "revision": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "fields": {
       "fieldType": {
        "type": "array",
        "value": {
         "type": "object",
         "value": {
          "key": {
           "fieldType": {
            "type": "string"
           },
           "optional": false
          },
          "label": {
           "fieldType": {
            "type": "string"
           },
           "optional": false
          },
          "type": {
           "fieldType": {
            "type": "union",
            "value": [
             {
              "type": "literal",
              "value": "text"
             },
             {
              "type": "literal",
              "value": "count"
             },
             {
              "type": "literal",
              "value": "date"
             },
             {
              "type": "literal",
              "value": "boolean"
             },
             {
              "type": "literal",
              "value": "choice"
             }
            ]
           },
           "optional": false
          },
          "purpose": {
           "fieldType": {
            "type": "string"
           },
           "optional": false
          },
          "subject": {
           "fieldType": {
            "type": "union",
            "value": [
             {
              "type": "literal",
              "value": "activity"
             },
             {
              "type": "literal",
              "value": "occupant"
             }
            ]
           },
           "optional": false
          },
          "stage": {
           "fieldType": {
            "type": "union",
            "value": [
             {
              "type": "literal",
              "value": "booking"
             },
             {
              "type": "literal",
              "value": "beforeService"
             },
             {
              "type": "literal",
              "value": "arrival"
             }
            ]
           },
           "optional": false
          },
          "audience": {
           "fieldType": {
            "type": "array",
            "value": {
             "type": "union",
             "value": [
              {
               "type": "literal",
               "value": "desk"
              },
              {
               "type": "literal",
               "value": "chat"
              },
              {
               "type": "literal",
               "value": "guest"
              },
              {
               "type": "literal",
               "value": "registration"
              }
             ]
            }
           },
           "optional": false
          },
          "visibility": {
           "fieldType": {
            "type": "union",
            "value": [
             {
              "type": "literal",
              "value": "standard"
             },
             {
              "type": "literal",
              "value": "restricted"
             }
            ]
           },
           "optional": false
          },
          "fulfillmentAudience": {
           "fieldType": {
            "type": "union",
            "value": [
             {
              "type": "literal",
              "value": "desk"
             },
             {
              "type": "literal",
              "value": "assigned"
             }
            ]
           },
           "optional": true
          },
          "required": {
           "fieldType": {
            "type": "boolean"
           },
           "optional": false
          },
          "choices": {
           "fieldType": {
            "type": "array",
            "value": {
             "type": "string"
            }
           },
           "optional": true
          },
          "condition": {
           "fieldType": {
            "type": "object",
            "value": {
             "key": {
              "fieldType": {
               "type": "string"
              },
              "optional": false
             },
             "equals": {
              "fieldType": {
               "type": "union",
               "value": [
                {
                 "type": "string"
                },
                {
                 "type": "number"
                },
                {
                 "type": "boolean"
                }
               ]
              },
              "optional": false
             }
            }
           },
           "optional": true
          }
         }
        }
       },
       "optional": false
      }
     }
    },
    "optional": false
   },
   "bookingAnswers": {
    "fieldType": {
     "type": "record",
     "keys": {
      "type": "string"
     },
     "values": {
      "fieldType": {
       "type": "union",
       "value": [
        {
         "type": "string"
        },
        {
         "type": "number"
        },
        {
         "type": "boolean"
        }
       ]
      },
      "optional": false
     }
    },
    "optional": false
   },
   "beforeServiceAnswers": {
    "fieldType": {
     "type": "record",
     "keys": {
      "type": "string"
     },
     "values": {
      "fieldType": {
       "type": "union",
       "value": [
        {
         "type": "string"
        },
        {
         "type": "number"
        },
        {
         "type": "boolean"
        }
       ]
      },
      "optional": false
     }
    },
    "optional": true
   },
   "revision": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   }
  }
 },
 "staffGrants": {
  "type": "object",
  "value": {
   "email": {
    "fieldType": {
     "type": "string"
    },
    "optional": false
   },
   "role": {
    "fieldType": {
     "type": "union",
     "value": [
      {
       "type": "literal",
       "value": "owner"
      },
      {
       "type": "union",
       "value": [
        {
         "type": "literal",
         "value": "manager"
        },
        {
         "type": "literal",
         "value": "cashier"
        }
       ]
      }
     ]
    },
    "optional": false
   },
   "branchIds": {
    "fieldType": {
     "type": "array",
     "value": {
      "type": "id",
      "tableName": "branches"
     }
    },
    "optional": false
   },
   "tokenIdentifier": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "revision": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   },
   "displayName": {
    "fieldType": {
     "type": "union",
     "value": [
      {
       "type": "string"
      },
      {
       "type": "null"
      }
     ]
    },
    "optional": true
   },
   "registrationPropertyIds": {
    "fieldType": {
     "type": "array",
     "value": {
      "type": "id",
      "tableName": "properties"
     }
    },
    "optional": true
   },
   "inviteExpiresAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   },
   "createdAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "updatedAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "updatedByEmail": {
    "fieldType": {
     "type": "string"
    },
    "optional": false
   }
  }
 },
 "bookingPayments": {
  "type": "object",
  "value": {
   "bookingId": {
    "fieldType": {
     "type": "id",
     "tableName": "bookings"
    },
    "optional": false
   },
   "providerPaymentIntentId": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "origin": {
    "fieldType": {
     "type": "union",
     "value": [
      {
       "type": "literal",
       "value": "manual"
      },
      {
       "type": "literal",
       "value": "pos"
      },
      {
       "type": "literal",
       "value": "online"
      }
     ]
    },
    "optional": false
   },
   "amount": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "currency": {
    "fieldType": {
     "type": "string"
    },
    "optional": false
   },
   "method": {
    "fieldType": {
     "type": "union",
     "value": [
      {
       "type": "literal",
       "value": "cash"
      },
      {
       "type": "literal",
       "value": "promptpay"
      },
      {
       "type": "literal",
       "value": "card"
      },
      {
       "type": "literal",
       "value": "transfer"
      },
      {
       "type": "literal",
       "value": "other"
      },
      {
       "type": "literal",
       "value": "unrecorded"
      },
      {
       "type": "literal",
       "value": "stripe"
      },
      {
       "type": "literal",
       "value": "provider"
      },
      {
       "type": "literal",
       "value": "order"
      }
     ]
    },
    "optional": false
   },
   "orderId": {
    "fieldType": {
     "type": "id",
     "tableName": "orders"
    },
    "optional": true
   },
   "effectiveAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "recordedAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "recordedBy": {
    "fieldType": {
     "type": "string"
    },
    "optional": false
   },
   "idempotencyKey": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "note": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "refunded": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "rangeRefund": {
    "fieldType": {
     "type": "object",
     "value": {
      "amount": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "reason": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "refundedBefore": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "status": {
       "fieldType": {
        "type": "union",
        "value": [
         {
          "type": "literal",
          "value": "pending"
         },
         {
          "type": "literal",
          "value": "failed"
         },
         {
          "type": "literal",
          "value": "succeeded"
         }
        ]
       },
       "optional": false
      }
     }
    },
    "optional": true
   },
   "priceStage": {
    "fieldType": {
     "type": "union",
     "value": [
      {
       "type": "literal",
       "value": "deposit"
      },
      {
       "type": "literal",
       "value": "balance"
      }
     ]
    },
    "optional": true
   },
   "depositOffer": {
    "fieldType": {
     "type": "object",
     "value": {
      "version": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "propertyName": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "propertySlug": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "checkIn": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "checkOut": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "nights": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "currency": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "minimum": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "maximum": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "deposit": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "minimumTotal": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "maximumTotal": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "dueNow": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "conditions": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "termsVersion": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "cancellationPolicy": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "directDiscountPercent": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      },
      "couponCode": {
       "fieldType": {
        "type": "string"
       },
       "optional": true
      },
      "previousVersion": {
       "fieldType": {
        "type": "string"
       },
       "optional": true
      }
     }
    },
    "optional": true
   },
   "status": {
    "fieldType": {
     "type": "union",
     "value": [
      {
       "type": "literal",
       "value": "recorded"
      },
      {
       "type": "literal",
       "value": "cancelled"
      }
     ]
    },
    "optional": false
   },
   "cancelledAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   },
   "cancelledBy": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "cancelReason": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "amendedAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   },
   "amendedBy": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "bankEvidence": {
    "fieldType": {
     "type": "object",
     "value": {
      "checkId": {
       "fieldType": {
        "type": "id",
        "tableName": "guestTransferChecks"
       },
       "optional": false
      },
      "accountKey": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "creditKey": {
       "fieldType": {
        "type": "string"
       },
       "optional": false
      },
      "receivedAt": {
       "fieldType": {
        "type": "number"
       },
       "optional": false
      }
     }
    },
    "optional": true
   },
   "provider": {
    "fieldType": {
     "type": "literal",
     "value": "stripe"
    },
    "optional": true
   },
   "tender": {
    "fieldType": {
     "type": "union",
     "value": [
      {
       "type": "literal",
       "value": "card"
      },
      {
       "type": "literal",
       "value": "promptpay"
      }
     ]
    },
    "optional": true
   }
  }
 },
 "customers": {
  "type": "object",
  "value": {
   "revision": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   },
   "archivedAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   },
   "mergedInto": {
    "fieldType": {
     "type": "id",
     "tableName": "customers"
    },
    "optional": true
   },
   "mergedAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   },
   "mergeKey": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "mergeReason": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "name": {
    "fieldType": {
     "type": "string"
    },
    "optional": false
   },
   "phone": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "phoneDigits": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "phoneLast4": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "email": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "emailNormalized": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "notes": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "birthday": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "anniversary": {
    "fieldType": {
     "type": "string"
    },
    "optional": true
   },
   "occasionsRevision": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   },
   "createdBy": {
    "fieldType": {
     "type": "string"
    },
    "optional": false
   },
   "createdAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "updatedAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   }
  }
 },
 "receiptLinks": {
  "type": "object",
  "value": {
   "orderId": {
    "fieldType": {
     "type": "id",
     "tableName": "orders"
    },
    "optional": false
   },
   "secretHash": {
    "fieldType": {
     "type": "string"
    },
    "optional": false
   },
   "createdAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "expiresAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": false
   },
   "openedAt": {
    "fieldType": {
     "type": "number"
    },
    "optional": true
   }
  }
 }
};
